"use client";
import { useId, useState } from "react";
import { Check, X } from "lucide-react";
import { ESPECIES_BASE } from "@/lib/forraje";
import { PASTOS_CR } from "@/lib/dominio";
import type { Resultado } from "@/lib/acciones";

export type OpcionPasto = { nombre: string; base: string | null; propio: boolean };

const NUEVO = "__nuevo";
const DE_CR = new Set<string>(PASTOS_CR);

type Props = {
  opciones: OpcionPasto[];
  /** Guarda un tipo nuevo en la lista de la ganadería: JSON { nombre, base }; devuelve el nombre guardado en `mensaje`. */
  guardar?: (payload: string) => Promise<Resultado>;
  defaultValue?: string | null;
  /** Modo controlado (paneles del mapa) */
  value?: string;
  onChange?: (v: string) => void;
  /** Texto de la opción vacía */
  vacio?: string;
  /** Opción extra al inicio, p. ej. «No cambiar» en ediciones masivas */
  extra?: { value: string; label: string };
  className?: string;
  id?: string;
  name?: string;
  disabled?: boolean;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
  "aria-label"?: string;
};

/**
 * Tipo de pasto: lista de referencia de CR, los agregados por la ganadería y los que ya usan sus potreros.
 * «Agregar otro tipo…» abre un mini formulario (nombre y a qué pasto se parece en su crecimiento) sin salir del formulario.
 * Recibe id, name y atributos ARIA de <Field>.
 */
export function SelectorPasto({ opciones, guardar, defaultValue, value, onChange, vacio = "Sin definir", extra, className = "input", ...rest }: Props) {
  const uid = useId();
  const [interno, setInterno] = useState(defaultValue ?? (extra ? extra.value : ""));
  const valor = value ?? interno;
  const cambiar = (v: string) => (onChange ? onChange(v) : setInterno(v));
  const [lista, setLista] = useState(opciones);
  const [agregando, setAgregando] = useState(false);
  const [nombre, setNombre] = useState("");
  const [base, setBase] = useState("natural");
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);

  const deCR = lista.filter((o) => DE_CR.has(o.nombre));
  const propios = lista.filter((o) => o.propio);
  // Nombres que ya tienen potreros sin estar en ninguna lista (escritos a mano o importados)
  const enUso = lista.filter((o) => !o.propio && !DE_CR.has(o.nombre));
  const enLista = valor === "" || valor === extra?.value || lista.some((o) => o.nombre === valor);

  async function agregar() {
    if (!guardar) return;
    const n = nombre.trim();
    if (!n) return setError("Escribe el nombre del pasto.");
    setError(null);
    setGuardando(true);
    const r = await guardar(JSON.stringify({ nombre: n, base }));
    setGuardando(false);
    if (!r?.ok) return setError(r?.error ?? "No se pudo guardar.");
    const guardado = r.mensaje ?? n;
    if (!lista.some((o) => o.nombre === guardado)) setLista([...lista, { nombre: guardado, base, propio: true }]);
    cambiar(guardado);
    setAgregando(false);
    setNombre("");
  }

  return (
    <span className="block">
      <select
        {...rest}
        className={className}
        value={agregando ? NUEVO : valor}
        onChange={(e) => {
          if (e.target.value === NUEVO) {
            setAgregando(true);
            setError(null);
          } else {
            setAgregando(false);
            cambiar(e.target.value);
          }
        }}
      >
        {extra && <option value={extra.value}>{extra.label}</option>}
        <option value="">{vacio}</option>
        {!enLista && <option value={valor}>{valor}</option>}
        <optgroup label="Pastos comunes en Costa Rica">
          {deCR.map((o) => (
            <option key={o.nombre} value={o.nombre}>{o.nombre}</option>
          ))}
        </optgroup>
        {propios.length > 0 && (
          <optgroup label="Agregados por tu ganadería">
            {propios.map((o) => (
              <option key={o.nombre} value={o.nombre}>{o.nombre}</option>
            ))}
          </optgroup>
        )}
        {enUso.length > 0 && (
          <optgroup label="Otros nombres en tus potreros">
            {enUso.map((o) => (
              <option key={o.nombre} value={o.nombre}>{o.nombre}</option>
            ))}
          </optgroup>
        )}
        {guardar && <option value={NUEVO}>＋ Agregar otro tipo de pasto…</option>}
      </select>
      {/* El valor viaja en un campo oculto mientras se agrega uno nuevo (el select muestra «Agregar…») */}
      {agregando && rest.name && <input type="hidden" name={rest.name} value={valor} />}
      {agregando && (
        <span className="mt-2 block space-y-2 rounded-xl border border-border bg-surface-2 p-3" role="group" aria-label="Nuevo tipo de pasto">
          <label className="block text-xs font-semibold" htmlFor={`${uid}-n`}>Nombre del pasto</label>
          <input
            id={`${uid}-n`}
            className="input"
            value={nombre}
            maxLength={80}
            placeholder="Ej. Brachiaria Cobra"
            autoFocus
            onChange={(e) => setNombre(e.target.value)}
            onKeyDown={(e) => {
              // Enter no debe enviar el formulario de afuera
              if (e.key === "Enter") {
                e.preventDefault();
                void agregar();
              }
            }}
          />
          <label className="block text-xs font-semibold" htmlFor={`${uid}-b`}>Crece como</label>
          <select id={`${uid}-b`} className="input" value={base} onChange={(e) => setBase(e.target.value)} title="El modelo de forraje usa el crecimiento, la altura y las hojas de este pasto de referencia">
            {ESPECIES_BASE.map((p) => (
              <option key={p.clave} value={p.clave}>{p.label}</option>
            ))}
          </select>
          <span className="block text-xs text-muted">Se guarda en la lista de tu ganadería para usarlo en otros potreros.</span>
          {error && <span role="alert" className="block text-xs font-medium text-danger">{error}</span>}
          <span className="flex gap-2">
            <button type="button" className="btn min-h-9 flex-1" onClick={agregar} disabled={guardando}>
              <Check className="size-4" aria-hidden /> {guardando ? "Guardando…" : "Guardar pasto"}
            </button>
            <button type="button" className="btn-ghost min-h-9" onClick={() => setAgregando(false)} aria-label="Cancelar" title="Cancelar">
              <X className="size-4" aria-hidden />
            </button>
          </span>
        </span>
      )}
    </span>
  );
}
