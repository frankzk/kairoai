// Catálogo de productos de una tienda SIN Shopify (Mireva El Salvador, 01/12/2026).
//
// "Crear en iComfly" de Leads elige los productos de /api/shopify/products
// (Shopify o, si no contesta, el respaldo de Shopify). El Salvador vende solo
// por iComfly: su catálogo sale de la herramienta listar_productos del conector
// de iComfly de la tienda (ICOMFLY_SV_MCP_URL / _TOKEN), con la misma forma que
// el de Shopify. iComfly no devuelve variantes ahí: cada producto es una opción.
// El pedido se vincula después al producto por su nombre (consultar_producto),
// igual que con el catálogo de Shopify.
//
// La parte pura se prueba en tests/mireva-sv.test.ts.

import type { ShopifyProductOption } from "@/app/api/shopify/products/route";
import { llamarHerramientaIcomfly } from "./icomfly-mcp";
import type { FinanceStoreCode } from "./store-config";

/** Tope de productos que se piden (la tienda tiene decenas). */
export const LIMITE_CATALOGO_ICOMFLY = 200;

/** Los productos activos de listar_productos, con la forma del selector de productos. */
export function productosDeIcomfly(resultado: Record<string, unknown>): ShopifyProductOption[] {
  const lista = Array.isArray(resultado.productos) ? (resultado.productos as Array<Record<string, unknown>>) : [];
  const productos: ShopifyProductOption[] = [];
  for (const p of lista) {
    const id = Number(p.id);
    const nombre = typeof p.name === "string" ? p.name.trim() : "";
    if (!Number.isSafeInteger(id) || id <= 0 || !nombre) continue;
    if (typeof p.status === "string" && p.status !== "active") continue;
    const precio = Number(p.price);
    productos.push({
      variant_id: id,
      product_id: id,
      product_title: nombre,
      variant_title: "",
      display_name: nombre,
      sku: "",
      // Con centavos: en dólares $34.90 no es $35.
      price: Number.isFinite(precio) && precio > 0 ? Math.round(precio * 100) / 100 : 0,
    });
  }
  return productos.sort((a, b) => a.display_name.localeCompare(b.display_name, "es"));
}

export async function cargarCatalogoIcomfly(storeCode: FinanceStoreCode): Promise<ShopifyProductOption[]> {
  const resultado = await llamarHerramientaIcomfly(storeCode, "listar_productos", {
    estado: "active",
    limite: LIMITE_CATALOGO_ICOMFLY,
  });
  return productosDeIcomfly(resultado);
}
