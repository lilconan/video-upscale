import type { Metadata } from "next";
import Container from "@/components/Container";
import Studio from "@/components/Studio";

// Canonical lives on the page, not the root layout, so the 404 page does not point at the home page.
export const metadata: Metadata = { alternates: { canonical: "/" } };

export default function Home() {
  return (
    <Container className="flex flex-col gap-14">
      <section className="flex flex-col gap-6">
        <div className="flex flex-col gap-3">
          <h1 className="text-balance text-3xl font-bold tracking-tight sm:text-[40px] sm:leading-tight">
            흐린 영상을 <span className="text-gradient">선명하게</span> 키우는 AI 업스케일러
          </h1>
          <p className="text-pretty text-[17px] leading-relaxed text-muted">
            Real-ESRGAN 모델이 동영상과 이미지를 최대 4배까지 확대하면서 노이즈를 함께 정리합니다. 파일은 서버로 보내지
            않고 이 브라우저 안에서 처리하며, 회원가입 없이 무료로 쓸 수 있습니다.
          </p>
        </div>
        <Studio />
      </section>
    </Container>
  );
}
