"use client";
import { useEffect, useRef } from "react";

/**
 * Viñetas de ayuda en toda la app.
 *
 * Cualquier elemento con `data-tip="…"` o `title="…"` muestra una viñeta al pasar el mouse, al enfocarlo con el
 * teclado o al mantenerlo presionado en el celular. Los botones de solo ícono muestran su `aria-label`.
 * El `title` se pasa a `data-tip` la primera vez para que el navegador no muestre además su globo nativo.
 * Una sola viñeta para toda la página (se monta una vez en el layout raíz).
 */
const RETRASO_MS = 350;
const PRESIONAR_MS = 550;
const SELECTOR = "[data-tip],[title],button[aria-label],a[aria-label],[role='button'][aria-label],[role='radio'][aria-label]";

function textoDe(el: Element): string | null {
  const tip = el.getAttribute("data-tip") || el.getAttribute("title") || el.getAttribute("data-titulo");
  if (tip) return tip;
  // Botón o enlace sin texto visible: su etiqueta accesible
  const label = el.getAttribute("aria-label");
  if (label && !(el.textContent ?? "").trim()) return label;
  return null;
}

function objetivo(e: Event): { el: HTMLElement; texto: string } | null {
  let n = e.target instanceof Element ? e.target.closest(SELECTOR) : null;
  while (n) {
    // Dentro del lienzo del mapa no hay ayudas (los polígonos tienen su propio panel)
    if (n.closest("canvas")) return null;
    const texto = textoDe(n);
    if (texto) return { el: n as HTMLElement, texto };
    n = n.parentElement?.closest(SELECTOR) ?? null;
  }
  return null;
}

export function Ayudas() {
  const burbuja = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const b = burbuja.current!;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let actual: HTMLElement | null = null;
    // Mientras el mouse está encima, el `title` se guarda aparte para que el navegador no muestre su globo
    // (se devuelve al salir: lo siguen usando los lectores de pantalla y las pruebas).
    let sinTitulo: Element | null = null;
    const devolverTitulo = () => {
      if (sinTitulo?.hasAttribute("data-titulo")) {
        sinTitulo.setAttribute("title", sinTitulo.getAttribute("data-titulo")!);
        sinTitulo.removeAttribute("data-titulo");
      }
      sinTitulo = null;
    };
    const guardarTitulo = (el: Element) => {
      if (el === sinTitulo) return;
      devolverTitulo();
      const t = el.getAttribute("title");
      if (!t) return;
      el.setAttribute("data-titulo", t);
      el.removeAttribute("title");
      sinTitulo = el;
    };

    const ocultar = () => {
      devolverTitulo();
      clearTimeout(timer);
      if (actual?.getAttribute("aria-describedby") === "ayuda-flotante") actual.removeAttribute("aria-describedby");
      actual = null;
      b.dataset.visible = "false";
    };

    const mostrar = (el: HTMLElement, texto: string) => {
      if (!el.isConnected) return;
      actual = el;
      b.textContent = texto;
      b.dataset.visible = "true";
      if (!el.hasAttribute("aria-describedby")) el.setAttribute("aria-describedby", "ayuda-flotante");
      const r = el.getBoundingClientRect();
      const w = b.offsetWidth;
      const h = b.offsetHeight;
      const margen = 8;
      let x = r.left + r.width / 2 - w / 2;
      x = Math.max(margen, Math.min(x, window.innerWidth - w - margen));
      // Arriba del elemento; si no cabe, abajo
      let y = r.top - h - 8;
      if (y < margen) y = r.bottom + 8;
      b.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    };

    const programar = (e: Event, ms: number) => {
      const o = objetivo(e);
      if (!o) return ocultar();
      if (e.type === "pointerover") guardarTitulo(o.el);
      if (o.el === actual) return;
      clearTimeout(timer);
      timer = setTimeout(() => mostrar(o.el, o.texto), ms);
    };

    const onOver = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      programar(e, actual ? 60 : RETRASO_MS);
    };
    const onOut = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const hacia = e.relatedTarget instanceof Node ? e.relatedTarget : null;
      const origen = actual ?? (sinTitulo as HTMLElement | null);
      if (hacia && origen?.contains(hacia)) return;
      ocultar();
    };
    const onFocus = (e: FocusEvent) => {
      // Solo con teclado (no al hacer clic)
      if (e.target instanceof Element && e.target.matches(":focus-visible")) programar(e, 0);
    };
    let presion: ReturnType<typeof setTimeout> | undefined;
    const onDown = (e: PointerEvent) => {
      if (e.pointerType === "mouse") return ocultar();
      clearTimeout(presion);
      const o = objetivo(e);
      if (o) presion = setTimeout(() => mostrar(o.el, o.texto), PRESIONAR_MS);
    };
    const onUp = (e: PointerEvent) => {
      if (e.pointerType === "mouse") return;
      clearTimeout(presion);
      if (actual) setTimeout(ocultar, 1600);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && ocultar();

    document.addEventListener("pointerover", onOver, true);
    document.addEventListener("pointerout", onOut, true);
    document.addEventListener("focusin", onFocus, true);
    document.addEventListener("focusout", ocultar, true);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("pointerup", onUp, true);
    document.addEventListener("pointercancel", onUp, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", ocultar, true);
    window.addEventListener("resize", ocultar);
    return () => {
      ocultar();
      document.removeEventListener("pointerover", onOver, true);
      document.removeEventListener("pointerout", onOut, true);
      document.removeEventListener("focusin", onFocus, true);
      document.removeEventListener("focusout", ocultar, true);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("pointerup", onUp, true);
      document.removeEventListener("pointercancel", onUp, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", ocultar, true);
      window.removeEventListener("resize", ocultar);
    };
  }, []);

  return <div ref={burbuja} id="ayuda-flotante" role="tooltip" data-visible="false" className="ayuda-flotante" />;
}
