"use client";

import { sanitizeExternalError } from "@/lib/api-errors";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, Loader2, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import EntregaWyn from "@/components/EntregaWyn";
import { Input } from "@/components/ui/input";
import { ProductPicker } from "@/components/ProductPicker";
import { Badge } from "@/components/ui/badge";
import type { ShopifyProductOption } from "@/app/api/shopify/products/route";
import { getCurrencySymbol, getStoreRegions } from "@/lib/store-config";
import { getVendedoraId, setVendedoraId as persistVendedoraId, vendedoraBloqueada } from "@/lib/vendedora";
import { ClienteHistorialChip } from "@/components/ClienteHistorialChip";
import { RiesgoEntregaAviso } from "@/components/RiesgoEntregaAviso";
import { HuellaRedAviso } from "@/components/HuellaRed";
import type { HuellaRed } from "@/lib/icomfly-huella";
import type { ClienteHistorial } from "@/lib/cliente-historial";

const norm = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

function matchProvince(raw: string | undefined, options: string[]): string {
  if (!raw) return "";
  const n = norm(raw);
  return options.find((p) => norm(p) === n || n.includes(norm(p))) ?? "";
}

interface Staff {
  id: number;
  name: string;
  active: boolean;
}

interface LeadLike {
  id: number;
  name: string | null;
  phone: string;
}

interface OrderLine {
  key: number;
  product: ShopifyProductOption | null;
  quantity: number;
  price: string;
}

let lineSeq = 1;
const newLine = (): OrderLine => ({ key: lineSeq++, product: null, quantity: 1, price: "" });

export default function CreateOrderPanel({
  lead,
  store,
  destino = "icomfly",
  historialEntregas = null,
  huellaRed = null,
  onCreated,
}: {
  lead: LeadLike;
  store: string;
  /** Donde se crea el pedido: Shopify (hasta el 28/10/2026) o iComfly. */
  destino?: "shopify" | "icomfly";
  /**
   * Historial de entrega del cliente (regla de Gestion), ya cargado por la
   * ficha. Si devuelve seguido se avisa antes de crear; no se bloquea.
   */
  historialEntregas?: ClienteHistorial | null;
  /** Huella del cliente en la red de iComfly (otras tiendas); null si no hay. */
  huellaRed?: HuellaRed | null;
  onCreated: (orderName: string) => void;
}) {
  const plataforma = destino === "icomfly" ? "iComfly" : "Shopify";
  // Division administrativa y moneda segun el pais de la tienda: CR usa
  // provincia/canton y colones; HN departamento/municipio y lempiras.
  // useMemo para que el objeto sea estable entre renders (lo usa un efecto).
  const regions = useMemo(() => getStoreRegions(store), [store]);
  const currency = getCurrencySymbol(store);

  const [staff, setStaff] = useState<Staff[]>([]);
  const [vendedoraId, setVendedoraId] = useState<number | null>(null);
  const [products, setProducts] = useState<ShopifyProductOption[]>([]);
  const [productsLoading, setProductsLoading] = useState(true);
  const [productsError, setProductsError] = useState("");
  const [existingCustomer, setExistingCustomer] = useState<{ orders_count?: number } | null>(null);

  const [lines, setLines] = useState<OrderLine[]>([newLine()]);
  const [discountValue, setDiscountValue] = useState("");
  const [discountType, setDiscountType] = useState<"percentage" | "fixed_amount">("percentage");

  const [name, setName] = useState(lead.name ?? "");
  const [province, setProvince] = useState("");
  const [canton, setCanton] = useState("");
  const [address, setAddress] = useState("");
  const [reference, setReference] = useState("");
  const ubicacionWyn = useMemo(
    () => ({ provincia: province, canton, direccion: [address, reference].filter(Boolean).join(", ") }),
    [province, canton, address, reference],
  );
  const [paymentMethod, setPaymentMethod] = useState<"cod" | "sinpe">("cod");

  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdOrder, setCreatedOrder] = useState<{ name: string; displayName: string } | null>(null);
  const receiptKey = `icomfly-attempt:${store}:${lead.id}`;
  const [pending, setPending] = useState<{request_id:string;icomfly_id?:string|null;message?:string}|null>(null);
  const [receiptLoaded,setReceiptLoaded]=useState(false);
  useEffect(()=>{
    const saved=localStorage.getItem(receiptKey);
    if(saved)setPending({request_id:saved,message:"Hay una solicitud anterior pendiente de comprobar."});
    setReceiptLoaded(true);
  },[receiptKey]);
  const [aviso, setAviso] = useState<string | null>(null);

  // Asesoras + recordar la seleccionada.
  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(`/api/finance/payroll-staff`);
        const data = await res.json();
        const list: Staff[] = (data.staff ?? []).filter((s: Staff) => s.active !== false);
        setStaff(list);
        const saved = getVendedoraId();
        if (saved && list.some((s) => s.id === saved)) setVendedoraId(saved);
      } catch {
        /* ignore */
      }
    })();
  }, []);

  // Productos de la tienda.
  useEffect(() => {
    (async () => {
      setProductsLoading(true);
      setProductsError("");
      try {
        const res = await fetch(`/api/shopify/products?store=${store}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Error al cargar productos");
        setProducts(data.products ?? data ?? []);
      } catch (err) {
        setProductsError(err instanceof Error ? err.message : "Error al cargar productos");
      } finally {
        setProductsLoading(false);
      }
    })();
  }, [store]);

  // Precarga desde Shopify si el cliente ya existe (por telefono).
  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(`/api/leads/${lead.id}/customer?store=${store}`);
        const data = await res.json();
        if (data?.found) {
          setExistingCustomer({ orders_count: data.orders_count });
          if (data.name) setName((prev) => prev || data.name);
          const prov = matchProvince(data.province, regions.options);
          if (prov) setProvince(prov);
          if (data.city) setCanton((prev) => prev || data.city);
          if (data.address1) setAddress((prev) => prev || data.address1);
        }
      } catch {
        /* ignore: la precarga es best-effort */
      }
    })();
  }, [lead.id, store, regions.options]);

  const selectVendedora = (id: number) => {
    setVendedoraId(id);
    persistVendedoraId(id);
  };

  const updateLine = useCallback((key: number, patch: Partial<OrderLine>) => {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }, []);

  const setLineProduct = useCallback((key: number, product: ShopifyProductOption | null) => {
    setLines((prev) =>
      prev.map((l) =>
        l.key === key
          ? { ...l, product, price: product && !l.price ? String(product.price ?? "") : l.price }
          : l
      )
    );
  }, []);

  const addLine = () => setLines((prev) => [...prev, newLine()]);
  const removeLine = (key: number) =>
    setLines((prev) => (prev.length > 1 ? prev.filter((l) => l.key !== key) : prev));

  const gross = useMemo(
    () => lines.reduce((sum, l) => sum + (Number(l.price) || 0) * (Number(l.quantity) || 0), 0),
    [lines]
  );
  const total = useMemo(() => {
    const d = Number(discountValue) || 0;
    if (d <= 0) return gross;
    return discountType === "percentage" ? gross * (1 - d / 100) : Math.max(0, gross - d);
  }, [gross, discountValue, discountType]);

  const validLines = lines.filter((l) => l.product && Number(l.quantity) > 0 && Number(l.price) > 0);
  // iComfly no crea el pedido sin direccion, ciudad y departamento.
  const faltaEnvio = destino === "icomfly" && (!address.trim() || !canton.trim() || !province);
  const canSubmit = vendedoraId != null && validLines.length > 0 && !submitting && !faltaEnvio && receiptLoaded && !pending;

  async function submit() {
    if (!canSubmit && !pending) return;
    if(submitting)return;
    setSubmitting(true);
    setError(null);
    const requestId=pending?.request_id??crypto.randomUUID();
    const wasPending=!!pending;
    localStorage.setItem(receiptKey,requestId);
    setPending({request_id:requestId,message:"Consultando confirmación de iComfly…"});
    try {
      const res = await fetch(`/api/leads/${lead.id}/order`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(wasPending ? {store,destino:"icomfly",request_id:requestId,vendedora_id:vendedoraId} : {
          request_id:requestId,
          store,
          destino,
          vendedora_id: vendedoraId,
          items: validLines.map((l) => ({
            variant_id: l.product!.variant_id,
            sku: l.product!.sku,
            title: l.product!.display_name,
            product_title: l.product!.product_title,
            variant_title: l.product!.variant_title,
            price: Number(l.price),
            quantity: Number(l.quantity),
          })),
          shipping: { name, province, canton, address, reference },
          discount: Number(discountValue) > 0 ? { value: Number(discountValue), type: discountType } : undefined,
          payment_method: paymentMethod,
        }),
      });
      const data = await res.json();
      if(data.pending || res.status===202){
        const receipt={request_id:data.request_id||requestId,icomfly_id:data.icomfly_id,message:data.message};
        localStorage.setItem(receiptKey,receipt.request_id);
        setPending(receipt);
        return;
      }
      if (!res.ok){
        if(res.status<500){localStorage.removeItem(receiptKey);setPending(null);}
        throw new Error(data.error || "No se pudo verificar la solicitud.");
      }
      if(data.verified!==true || !data.order_name)throw new Error("Falta la confirmación verificada de iComfly.");
      localStorage.removeItem(receiptKey);
      setPending(null);
      // Confirmacion DENTRO del drawer: no cerramos, mostramos exito y
      // refrescamos el tablero por detras.
      setCreatedOrder({ name: data.order_name, displayName: data.order_display_name || data.order_name });
      setAviso(data.aviso ?? null);
      onCreated(data.order_name);
    } catch (err) {
      setError(sanitizeExternalError(err instanceof Error ? err.message : "", "Error al crear el pedido"));
      setConfirming(false);
    } finally {
      setSubmitting(false);
    }
  }

  function resetForNew() {
    setCreatedOrder(null);
    setPending(null);
    localStorage.removeItem(receiptKey);
    setAviso(null);
    setConfirming(false);
    setLines([newLine()]);
    setDiscountValue("");
  }

  if (pending) {
    return <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center" role="status">
      <p className="text-lg font-semibold">Pendiente de verificación</p>
      {pending.icomfly_id && <p>Referencia de iComfly: <strong>{pending.icomfly_id}</strong></p>}
      <p className="text-sm text-muted-foreground">{pending.message || "La solicitud no tiene confirmación todavía."}</p>
      <p className="text-sm">Volver a consultar comprueba el mismo intento. No crea otro pedido.</p>
      {error && <p className="text-sm text-red-400">{error}</p>}
      <Button disabled={submitting} onClick={submit}>{submitting?"Verificando en iComfly…":"Volver a consultar"}</Button>
    </div>;
  }

  if (createdOrder) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-full bg-emerald-500/15">
          <CheckCircle2 className="h-8 w-8 text-emerald-400" />
        </div>
        <p className="text-lg font-semibold">Pedido verificado en iComfly</p>
        <p className="text-sm text-muted-foreground">
          Se generó el pedido <span className="font-medium text-foreground">{createdOrder.displayName}</span> en {plataforma}.
          {!aviso && <> El lead pasó a <span className="font-medium text-foreground">Ganados</span>.</>}
        </p>
        {createdOrder.displayName !== createdOrder.name ? (
          <p className="text-xs text-muted-foreground">Referencia interna de Kairo: {createdOrder.name}</p>
        ) : (
          <p className="text-xs text-muted-foreground">El correlativo de iComfly aún no está disponible.</p>
        )}
        {aviso && <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-300">{aviso}</p>}
        <Button variant="outline" className="mt-2" onClick={resetForNew}>
          <Plus className="mr-2 h-4 w-4" /> Crear otro pedido
        </Button>
        <p className="text-xs text-muted-foreground/70">Cierra este panel con “Ocultar pedido” o la ✕ del drawer.</p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
        <p className="font-medium">{destino === "icomfly" ? "Crear pedido en iComfly" : "Crear pedido"}</p>
        {existingCustomer && (
          <Badge variant="success" className="gap-1">
            <CheckCircle2 className="h-3 w-3" /> Cliente en Shopify
            {existingCustomer.orders_count != null ? ` · ${existingCustomer.orders_count} pedidos` : ""}
          </Badge>
        )}
        {historialEntregas && historialEntregas.total > 0 && (
          <ClienteHistorialChip historial={historialEntregas} delCliente className="mt-0" />
        )}
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-4">
        {error && (
          <p className="rounded-md border border-destructive/50 bg-destructive/10 p-2 text-sm text-destructive">{error}</p>
        )}

        <div>
          <label className="mb-1 block text-xs font-medium text-muted-foreground">¿Quién eres? (asesora)</label>
          <select
            className="h-8 w-full rounded-md border border-input bg-card px-3 text-[13.5px] shadow-[0_1px_1px_rgb(20_20_31/0.04)]"
            value={vendedoraId ?? ""}
            // Una asesora fija (lib/vendedora.ts) no elige: queda a su nombre.
            disabled={vendedoraBloqueada() !== null}
            title={vendedoraBloqueada() !== null ? "Tus gestiones quedan a tu nombre" : undefined}
            onChange={(e) => selectVendedora(Number(e.target.value))}
          >
            <option value="" disabled>
              Selecciona tu nombre
            </option>
            {staff.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>

        {/* Productos (multiples lineas) */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-muted-foreground">Productos</label>
            <button
              type="button"
              onClick={addLine}
              className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
            >
              <Plus className="h-3 w-3" /> Agregar producto
            </button>
          </div>

          {lines.map((line, idx) => (
            <div key={line.key} className="rounded-md border border-border p-2">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11px] text-muted-foreground">Producto {idx + 1}</span>
                {lines.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeLine(line.key)}
                    className="text-muted-foreground hover:text-destructive"
                    aria-label="Quitar producto"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <ProductPicker
                label=""
                value={line.product}
                onChange={(p) => setLineProduct(line.key, p)}
                products={products}
                loading={productsLoading}
                error={productsError}
                currencySymbol={currency}
              />
              <div className="mt-2 grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] text-muted-foreground">Cantidad</label>
                  <Input
                    type="number"
                    min={1}
                    value={line.quantity}
                    onChange={(e) => updateLine(line.key, { quantity: Number(e.target.value) })}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-muted-foreground">Precio unitario ({currency})</label>
                  <Input
                    type="number"
                    min={0}
                    value={line.price}
                    onChange={(e) => updateLine(line.key, { price: e.target.value })}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Descuento a nivel de pedido */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">Descuento (todo el pedido)</label>
            <Input type="number" min={0} value={discountValue} onChange={(e) => setDiscountValue(e.target.value)} placeholder="0" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">Tipo descuento</label>
            <select
              className="h-8 w-full rounded-md border border-input bg-card px-3 text-[13.5px] shadow-[0_1px_1px_rgb(20_20_31/0.04)]"
              value={discountType}
              onChange={(e) => setDiscountType(e.target.value as "percentage" | "fixed_amount")}
            >
              <option value="percentage">% porcentaje</option>
              <option value="fixed_amount">{currency} monto fijo</option>
            </select>
          </div>
        </div>

        {/* Envio */}
        <div>
          <label className="mb-1 block text-xs font-medium text-muted-foreground">Nombre destinatario</label>
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">{regions.label}</label>
            <select
              className="h-8 w-full rounded-md border border-input bg-card px-3 text-[13.5px] shadow-[0_1px_1px_rgb(20_20_31/0.04)]"
              value={province}
              onChange={(e) => setProvince(e.target.value)}
            >
              <option value="">—</option>
              {regions.options.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">{regions.subLabel}</label>
            <Input value={canton} onChange={(e) => setCanton(e.target.value)} />
          </div>
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-muted-foreground">Dirección exacta</label>
          <Input value={address} onChange={(e) => setAddress(e.target.value)} />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-muted-foreground">Referencia</label>
          <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Color de casa, punto de referencia..." />
        </div>
        {/* Días de entrega de WYN mientras se escribe la ubicación (solo Costa Rica). */}
        <EntregaWyn store={store} ubicacion={ubicacionWyn} />
        <div>
          <label className="mb-1 block text-xs font-medium text-muted-foreground">Método de pago</label>
          <select
            className="h-8 w-full rounded-md border border-input bg-card px-3 text-[13.5px] shadow-[0_1px_1px_rgb(20_20_31/0.04)]"
            value={paymentMethod}
            onChange={(e) => setPaymentMethod(e.target.value as "cod" | "sinpe")}
          >
            <option value="cod">Contraentrega</option>
            <option value="sinpe">SINPE</option>
          </select>
        </div>
      </div>

      <div className="border-t border-border p-4">
        {/* Justo antes de crear: si el cliente devuelve seguido, se avisa. No
            bloquea; la decision es de supervision. */}
        <RiesgoEntregaAviso historial={historialEntregas} className="mb-3" />
        <HuellaRedAviso huella={huellaRed} className="mb-3" />
        <div className="mb-3 flex items-center justify-between text-sm">
          <span className="text-muted-foreground">
            Total{validLines.length > 1 ? ` · ${validLines.length} productos` : ""}
          </span>
          <span className="font-semibold">{currency}{total.toLocaleString("es-CR")}</span>
        </div>
        {!confirming ? (
          <>
            {faltaEnvio && (
              <p className="mb-2 text-center text-xs text-muted-foreground">
                iComfly pide la dirección, {regions.subLabel} y {regions.label}.
              </p>
            )}
            <Button className="w-full" disabled={!canSubmit} onClick={() => setConfirming(true)}>
              Revisar y crear pedido
            </Button>
          </>
        ) : (
          <div className="space-y-2">
            <p className="text-center text-xs text-muted-foreground">
              Se creará un pedido REAL en {plataforma} por {currency}{total.toLocaleString("es-CR")}. ¿Confirmas?
            </p>
            <div className="flex gap-2">
              <Button variant="outline" className="flex-1" disabled={submitting} onClick={() => setConfirming(false)}>
                Cancelar
              </Button>
              <Button className="flex-1" disabled={submitting} onClick={submit}>
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : "Confirmar y crear"}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
