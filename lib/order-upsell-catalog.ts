import type { IcomflyCatalogProduct, ManualOrderLine } from "./icomfly-manual-order";
import type { UpsellSelection } from "./order-upsell";

export interface UpsellProductOption { product_id: number; variant_id: string | null; name: string; price: number }
export function upsellProductOptions(product: IcomflyCatalogProduct & Record<string, unknown>): UpsellProductOption[] {
  let variants = product.variants;
  if (typeof variants === "string") variants = JSON.parse(variants);
  if (variants && !Array.isArray(variants) && typeof variants === "object") variants = (variants as Record<string, unknown>).generatedVariants;
  const rows = Array.isArray(variants) ? variants as Array<Record<string, unknown>> : [];
  if (!rows.length) return [{ product_id: Number(product.id), variant_id: null, name: product.name, price: Number(product.price) || 0 }];
  return rows.filter(v => v.id != null).map(v => ({
    product_id: Number(product.id), variant_id: String(v.id),
    name: `${product.name} · ${v.name || v.title || Object.values((v.combination ?? {}) as object).join(" / ") || v.id}`,
    price: Number(v.price ?? product.price) || 0,
  }));
}
export function selectedUpsellLine(product: IcomflyCatalogProduct & Record<string, unknown>, input: UpsellSelection): ManualOrderLine {
  if (Number(product.id) !== input.product_id || !Number.isSafeInteger(input.quantity) || input.quantity < 1 || input.quantity > 100 || !Number.isFinite(input.price) || input.price <= 0 || Math.round(input.price * 100) / 100 !== input.price) {
    throw new Error("El upsell requiere un producto, cantidad entera y precio mayor que cero con hasta dos decimales.");
  }
  const option = upsellProductOptions(product).find(o => o.variant_id === input.variant_id);
  if (!option) throw new Error("Selecciona una variante válida del producto.");
  return { productId: input.product_id, productName: product.name, variantId: input.variant_id,
    variantName: input.variant_id ? option.name.slice(product.name.length + 3) : null, price: input.price, quantity: input.quantity };
}

const normalizar = (t: string) => t.normalize("NFKC").toLowerCase().replace(/[\u2010-\u2015]/g, "-").replace(/\s+/g, " ").trim();

/**
 * La opción de catálogo (y su precio) de una línea del pedido. Normalmente la
 * misma variante. Un pedido web puede llegar SIN variante aunque el producto
 * las tenga: iComfly deja la variante solo en el nombre («… - Negro / L»,
 * 17/12/2026, IC-W1871 de Honduras). Entonces se toma, en este orden: la
 * variante con ese nombre, el precio si todas las variantes valen lo mismo, o
 * el precio base del producto. Una línea CON variante que ya no está en el
 * catálogo no se adivina: null.
 */
export function opcionDeLaLinea(product: IcomflyCatalogProduct & Record<string, unknown>, line: ManualOrderLine): UpsellProductOption | null {
  if (Number(product.id) !== line.productId) return null;
  const opciones = upsellProductOptions(product);
  const exacta = opciones.find(o => o.variant_id === line.variantId);
  if (exacta || line.variantId != null || !opciones.length) return exacta ?? null;
  const base = normalizar(String(product.name ?? ""));
  const nombre = normalizar(String(line.productName ?? ""));
  const sufijo = nombre.startsWith(base) ? nombre.slice(base.length).replace(/^\s*[-·:]\s*/, "") : nombre.split(" - ").pop() ?? "";
  if (sufijo) {
    const porNombre = opciones.find(o => normalizar(o.name.slice(String(product.name ?? "").length + 3)) === sufijo);
    if (porNombre) return porNombre;
  }
  if (new Set(opciones.map(o => o.price)).size === 1 && opciones[0].price > 0) return opciones[0];
  const precioBase = Number(product.price);
  return Number.isFinite(precioBase) && precioBase > 0 ? { product_id: Number(product.id), variant_id: null, name: String(product.name), price: precioBase } : null;
}

export function catalogSubtotalForUpsell(lines: ManualOrderLine[], products: Array<IcomflyCatalogProduct & Record<string, unknown>>): number {
  if (lines.length !== products.length) throw new Error("Falta verificar el catálogo del pedido.");
  return lines.reduce((sum, line, i) => {
    const option = opcionDeLaLinea(products[i], line);
    if (!option || !Number.isFinite(option.price) || option.price < 0) throw new Error("No se pudo verificar el precio de catálogo de un producto del pedido.");
    return sum + Math.round(option.price * 100) * line.quantity;
  }, 0) / 100;
}

/** Native order creation can apply an exact quantity offer to a catalog line. */
export function catalogTotalsForUpsell(lines: ManualOrderLine[], products: Array<IcomflyCatalogProduct & Record<string, unknown>>): number[] {
  const gross = catalogSubtotalForUpsell(lines, products);
  const offered = lines.reduce((sum, line, i) => {
    const product = products[i];
    const unit = opcionDeLaLinea(product, line)!.price;
    const base = Math.round(unit * 100) * line.quantity;
    let offers = product.quantity_offers;
    if (typeof offers === "string") offers = JSON.parse(offers);
    const prices = Array.isArray(offers) ? offers.flatMap(offer => {
      const o = offer as Record<string, unknown>;
      const price = Number(o.fixed_price);
      // Only the exact quantity and an explicit fixed total are authoritative.
      return Number(o.quantity) === line.quantity && o.fixed_price != null && o.fixed_price !== "" && Number.isFinite(price) && price >= 0 && Math.round(price * 100) <= base
        ? [Math.round(price * 100)] : [];
    }) : [];
    return sum + Math.min(base, ...prices);
  }, 0) / 100;
  return Array.from(new Set([gross, offered]));
}
