import Container from "./Container";
import Logo from "./Logo";

export default function SiteFooter() {
  return (
    <footer className="mt-20 border-t border-line bg-surface">
      <Container>
        <div className="flex flex-col gap-3 pt-11">
          <Logo />
          <p className="max-w-md text-sm leading-relaxed text-muted">
            이미지와 동영상을 AI로 확대하고 노이즈를 줄이는 무료 도구입니다. 파일은 서버로 보내지 않고 브라우저 안에서
            처리합니다.
          </p>
        </div>
        <div className="mt-9 flex flex-col gap-1 border-t border-line pb-7 pt-5 text-xs text-muted sm:flex-row sm:justify-between sm:gap-6">
          <p>© 2026 FRAMEUP. All rights reserved.</p>
          <p>Real-ESRGAN (BSD-3-Clause) · ONNX Runtime (MIT) · Mediabunny (MPL-2.0)</p>
        </div>
      </Container>
    </footer>
  );
}
