"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  LayoutDashboard,
  Map,
  Fence,
  Repeat2,
  Sprout,
  CloudRain,
  Package,
  Settings,
  MoreHorizontal,
  LogOut,
  Leaf,
  CalendarRange,
  ClipboardList,
  Calculator,
  FileBarChart,
  PlusCircle,
  Plus,
  Mountain,
  Bug,
  Milk,
  GitCompareArrows,
} from "lucide-react";
import { authClient } from "@/lib/auth/client";
import { limpiarDatosLocales } from "@/components/service-worker";

const ITEMS = [
  { href: "", label: "Inicio", icon: LayoutDashboard, movil: true, ayuda: "Resumen del día: potreros listos, ocupados, en espera y alertas" },
  { href: "/mapa", label: "Mapa", icon: Map, movil: true, ayuda: "Mapa satelital: dibujar, importar, editar límites y seleccionar varios potreros" },
  { href: "/registrar", label: "Registrar", icon: PlusCircle, movil: true, ayuda: "Registro rápido desde el potrero: mover lotes, aforos y lluvia" },
  { href: "/rotacion", label: "Rotación", icon: Repeat2, movil: true, ayuda: "Lotes, dónde está cada uno y el siguiente potrero sugerido" },
  { href: "/aplicaciones", label: "Aplicaciones", icon: Sprout, movil: false, ayuda: "Abonos, foliares y agroquímicos con su tiempo de espera" },
  { href: "/forraje", label: "Forraje", icon: Leaf, movil: false, ayuda: "Aforo automático con el clima del día, cuña forrajera y predicción de cada potrero" },
  { href: "/planificador", label: "Planificador", icon: CalendarRange, movil: false, ayuda: "Plan de pastoreo por lote con la oferta y la demanda de forraje" },
  { href: "/comparar", label: "Comparar", icon: GitCompareArrows, movil: false, ayuda: "Compara potreros entre sí o los ciclos de un mismo potrero" },
  { href: "/potreros", label: "Potreros", icon: Fence, movil: false, ayuda: "Lista por módulo; cambia pasto, módulo y días de varios potreros a la vez" },
  { href: "/labores", label: "Labores", icon: ClipboardList, movil: false, ayuda: "Siembras, chapias, cosechas, riegos, cercas y tareas pendientes" },
  { href: "/campo", label: "Aforos y lluvia", icon: CloudRain, movil: false, ayuda: "Aforos medidos y lluvia del pluviómetro" },
  { href: "/suelos", label: "Suelos", icon: Mountain, movil: false, ayuda: "Análisis de suelo y recomendaciones de encalado" },
  { href: "/plagas", label: "Plagas", icon: Bug, movil: false, ayuda: "Monitoreo de salivazo y otras plagas" },
  { href: "/insumos", label: "Insumos", icon: Package, movil: false, ayuda: "Catálogo de productos con precio, composición y tiempo de espera" },
  { href: "/herramientas", label: "Herramientas", icon: Calculator, movil: false, ayuda: "Calculadoras en metros: etapa de hoja, franjas, nitrógeno, banco forrajero" },
  { href: "/produccion", label: "Producción", icon: Milk, movil: false, ayuda: "Leche entregada y pesajes de los lotes" },
  { href: "/reportes", label: "Reportes", icon: FileBarChart, movil: false, ayuda: "Reportes para imprimir o enviar por WhatsApp" },
  { href: "/ajustes", label: "Ajustes", icon: Settings, movil: false, ayuda: "Ganadería, fincas, clima y equipo de trabajo" },
];

function activo(pathname: string, base: string, href: string) {
  const full = `${base}${href}`;
  return href === "" ? pathname === base : pathname === full || pathname.startsWith(`${full}/`);
}

export function Sidebar({ slug }: { slug: string }) {
  const pathname = usePathname();
  const base = `/app/${slug}`;
  return (
    <nav aria-label="Principal" className="flex flex-col gap-0.5">
      {ITEMS.map(({ href, label, icon: Icon, ayuda }) => {
        const on = activo(pathname, base, href);
        return (
          <Link
            key={href}
            href={`${base}${href}`}
            data-tip={ayuda}
            aria-current={on ? "page" : undefined}
            className={`flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors duration-150 ${
              on ? "bg-primary-soft text-primary-strong" : "text-muted hover:bg-surface-2 hover:text-foreground"
            }`}
          >
            <Icon className="size-[18px]" aria-hidden />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}

export function BottomNav({ slug }: { slug: string }) {
  const pathname = usePathname();
  const base = `/app/${slug}`;
  const masActivo = ITEMS.filter((i) => !i.movil).some((i) => activo(pathname, base, i.href)) || pathname === `${base}/mas`;
  const items = [...ITEMS.filter((i) => i.movil), { href: "/mas", label: "Más", icon: MoreHorizontal, movil: true, ayuda: "Todas las demás secciones" }];
  return (
    <nav
      aria-label="Principal"
      className="fixed inset-x-0 bottom-0 z-30 print:!hidden border-t border-border bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden"
    >
      <ul className="grid grid-cols-5">
        {items.map(({ href, label, icon: Icon, ayuda }) => {
          const on = href === "/mas" ? masActivo : activo(pathname, base, href);
          // Botón central destacado: lo que más se usa en el potrero
          if (href === "/registrar") {
            return (
              <li key={href} className="flex justify-center">
                <Link
                  href={`${base}${href}`}
                  aria-current={on ? "page" : undefined}
                  className="-mt-4 flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-semibold text-primary"
                >
                  <span className={`grid size-12 place-items-center rounded-full bg-primary text-on-primary shadow-lg ring-4 ring-surface ${on ? "outline-2 outline-offset-2 outline-primary" : ""}`}>
                    <Plus className="size-6" aria-hidden />
                  </span>
                  {label}
                </Link>
              </li>
            );
          }
          return (
            <li key={href}>
              <Link
                href={`${base}${href}`}
                data-tip={ayuda}
                aria-current={on ? "page" : undefined}
                className={`flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
                  on ? "text-primary" : "text-muted"
                }`}
              >
                <Icon className="size-5" aria-hidden />
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export function MenuMas({ slug }: { slug: string }) {
  const base = `/app/${slug}`;
  return (
    <ul className="card divide-y divide-border overflow-hidden">
      {ITEMS.filter((i) => !i.movil).map(({ href, label, icon: Icon, ayuda }) => (
        <li key={href}>
          <Link href={`${base}${href}`} className="flex min-h-14 items-center gap-3 px-4 py-2 font-medium hover:bg-surface-2">
            <Icon className="size-5 shrink-0 text-primary" aria-hidden />
            <span className="min-w-0">
              {label}
              <span className="block text-xs font-normal text-muted">{ayuda}</span>
            </span>
          </Link>
        </li>
      ))}
      <li>
        <Link href="/app" className="flex min-h-14 items-center gap-3 px-4 font-medium hover:bg-surface-2">
          <Repeat2 className="size-5 text-primary" aria-hidden />
          Cambiar de ganadería
        </Link>
      </li>
      <li>
        <SignOutButton className="flex min-h-14 w-full items-center gap-3 px-4 font-medium text-danger hover:bg-surface-2" />
      </li>
    </ul>
  );
}

export function SignOutButton({ className = "btn-ghost" }: { className?: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        // La cola de registros sin enviar se conserva: se envía al volver a iniciar sesión
        await limpiarDatosLocales();
        await authClient.signOut();
        router.push("/");
        router.refresh();
      }}
    >
      <LogOut className="size-[18px]" aria-hidden />
      Cerrar sesión
    </button>
  );
}
