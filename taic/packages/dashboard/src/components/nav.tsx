import Link from "next/link";

const links = [
  { href: "/", label: "Home" },
  { href: "/runs", label: "Runs" },
  { href: "/doctor", label: "Doctor" },
] as const;

export function Nav({ active }: { active?: "home" | "runs" | "doctor" }) {
  return (
    <nav className="app-nav" aria-label="Primary">
      <Link href="/" className="brand">
        taic-dashboard
      </Link>
      {links.map((l) => {
        const key =
          l.href === "/" ? "home" : l.href === "/runs" ? "runs" : "doctor";
        return (
          <Link
            key={l.href}
            href={l.href}
            className={active === key ? "active" : undefined}
          >
            {l.label}
          </Link>
        );
      })}
    </nav>
  );
}
