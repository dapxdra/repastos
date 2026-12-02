"use client";
import { COLORES_MODULO } from "@/lib/dominio";

/** Selector de color accesible (radios) para un módulo. */
export function SelectorColor({ name = "color", valor, legend = "Color en el mapa" }: { name?: string; valor?: string; legend?: string }) {
  return (
    <fieldset>
      <legend className="label">{legend}</legend>
      <div className="flex flex-wrap gap-1.5">
        {COLORES_MODULO.map((c, i) => (
          <label key={c.hex} className="relative cursor-pointer" title={c.label}>
            <input
              type="radio"
              name={name}
              value={c.hex}
              defaultChecked={valor ? valor === c.hex : i === 0}
              className="peer sr-only"
              aria-label={c.label}
            />
            <span
              className="block size-8 rounded-lg border border-black/15 ring-offset-2 ring-offset-surface transition peer-checked:ring-2 peer-checked:ring-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-primary"
              style={{ background: c.hex }}
              aria-hidden
            />
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Casilla que marca o desmarca todos los apartos de un grupo (data-grupo) dentro del formulario. */
export function MarcarGrupo({ grupo, etiqueta }: { grupo: string; etiqueta: string }) {
  return (
    <input
      type="checkbox"
      className="size-5 accent-[var(--primary)]"
      aria-label={etiqueta}
      onChange={(e) => {
        const form = e.currentTarget.form;
        form?.querySelectorAll<HTMLInputElement>(`input[data-grupo="${CSS.escape(grupo)}"]`).forEach((x) => (x.checked = e.currentTarget.checked));
      }}
    />
  );
}

/**
 * Botón que abre la comparativa (o el mapa) con los potreros marcados en el formulario donde está.
 * Las casillas son name="potreroIds"; sin ninguna marcada, avisa.
 */
export function AbrirMarcados({ base, destino, children, className = "btn-secondary", tip }: { base: string; destino: "comparar" | "mapa"; children: React.ReactNode; className?: string; tip?: string }) {
  return (
    <button
      type="button"
      className={className}
      data-tip={tip}
      onClick={(e) => {
        const ids = [...(e.currentTarget.form?.querySelectorAll<HTMLInputElement>('input[name="potreroIds"]:checked') ?? [])].map((x) => x.value);
        if (!ids.length) return alert("Marca al menos un potrero en la lista.");
        window.location.assign(destino === "comparar" ? `${base}/comparar?ids=${ids.slice(0, 8).join(",")}` : `${base}/mapa?sel=${ids.join(",")}`);
      }}
    >
      {children}
    </button>
  );
}
