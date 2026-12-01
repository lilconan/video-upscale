import Studio from "@/components/Studio";

export default function Home() {
  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-10">
      <h1 className="text-3xl font-bold tracking-tight">AI 화질 개선</h1>
      <p className="mt-2 text-neutral-600 dark:text-neutral-400">
        이미지와 동영상을 AI로 확대하고 노이즈를 줄입니다. 파일은 서버로 올라가지 않고 지금 쓰는 기기에서 바로
        처리되므로 무료로 제한 없이 쓸 수 있습니다.
      </p>
      <Studio />
    </main>
  );
}
