import Link from "next/link";
import Container from "./Container";
import Logo from "./Logo";

export default function SiteHeader() {
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-surface/90 backdrop-blur">
      <Container>
        <div className="flex h-16 items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Logo />
            <span className="rounded-full border border-[#ffc9a3] bg-[#fff4ec] px-2 py-0.5 text-[11px] font-semibold text-[#b8560f]">
              베타
            </span>
          </div>
          <nav aria-label="주 메뉴">
            <Link
              href="/"
              aria-current="page"
              className="flex h-[38px] items-center rounded-full bg-surface-muted px-3 text-sm font-semibold text-ink"
            >
              업스케일러
            </Link>
          </nav>
        </div>
      </Container>
    </header>
  );
}
