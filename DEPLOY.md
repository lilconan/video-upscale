# 배포 메모

웹 앱(`web/`)만 Cloudflare Pages에 정적 사이트로 올립니다. `worker/`(Modal GPU 서버)와 `tools/`는 배포하지 않습니다.

| 항목 | 값 |
|---|---|
| 사이트 주소 | https://frameup-ai.pages.dev (`frameup.pages.dev`는 다른 사람이 쓰고 있음) |
| GitHub | `lilconan/video-upscale` (비공개), 브랜치 `main` |
| Cloudflare Pages 프로젝트 | `frameup-ai` (Git 연결, main에 push하면 자동 배포. 2026-12-13 첫 배포) |
| Framework preset | None |
| Root directory | `web` (저장소 루트가 아니라 하위 폴더) |
| Build command | `npm run build` |
| Build output directory | `out` (Root directory 기준) |
| 환경 변수 | 아래 표 |

## 환경 변수

| 이름 | 값 | 설명 |
|---|---|---|
| `NODE_VERSION` | `22` | 빌드 Node 버전 |
| `NEXT_PUBLIC_SITE_URL` | `https://frameup-ai.pages.dev` | **필수.** 사이트맵·canonical·robots·공유 카드 주소에 쓰입니다. Cloudflare 빌드(`CF_PAGES=1`)에서 비어 있으면 `next.config.ts`가 빌드를 일부러 실패시킵니다 |

값을 바꾸면 다시 배포해야 반영됩니다.

## 이 프로젝트에만 해당하는 것

- **AI 런타임 버전:** `onnxruntime-web`은 `1.20.1`로 고정합니다(PixelUp과 같음). 1.31의 wasm은 29.5MB로 Cloudflare의 파일당 25MiB 한도를 넘습니다. 버전을 올리려면 `out/ort/<버전>/`의 가장 큰 파일이 25MiB 아래인지 먼저 확인합니다. `scripts/copy-ort.mjs`가 `predev`·`prebuild`에서 `public/ort/<버전>/`으로 복사합니다(`.gitignore` 대상).
- **캐시:** `public/_headers`. `/_next/static/*`와 `/ort/*`(버전 폴더)만 1년 캐시합니다. `/models/*.onnx`는 이름에 버전이 없어서 매번 재검증합니다. 모델을 같은 이름으로 바꿔도 안전하지만, 오래 캐시하려면 이름이나 경로에 버전을 넣어야 합니다.
- **공유 카드와 아이콘:** `public/og.png`는 `assets/og.svg`를 `scripts/render-og.py`로 그린 것입니다. Next.js의 `opengraph-image` 라우트는 정적 내보내기에서 확장자 없는 파일이 되어 쓰지 않습니다. 아이콘(`app/favicon.ico`, `app/apple-icon.png`, `public/icon-192.png`, `public/icon-512.png`)은 `app/icon.svg`에서 `scripts/make-icons.py`로 만듭니다.
- **이름:** FRAMEUP은 임시 이름입니다. 바꾸면 `lib/site.ts`, `components/Logo.tsx`, `components/SiteFooter.tsx`, `public/manifest.json`, `assets/og.svg`(다시 그리기)를 함께 고칩니다.

## 배포 후 확인

- 파일을 넣고 확대가 끝까지 되는지, 처리 장치가 "GPU 가속(WebGPU)"로 나오는지 확인합니다.
- 없는 주소가 404인지(200이면 루트 404.html이 빠진 것)
- `/sitemap.xml`, `/robots.txt`의 주소가 실제 주소인지
- 캐시 헤더: `curl -sI https://frameup-ai.pages.dev/ort/1.20.1/ort.webgpu.min.mjs | grep -i cache-control`

## 남은 일

- 2026-12-13 첫 배포 확인함: 홈·robots·sitemap·og.png 200, 없는 주소 404, `/ort/1.20.1/*` 1년 캐시, 실제 사이트에서 이미지 확대 동작.

- 2026-12-13 서치 콘솔·네이버 서치어드바이저에 사이트를 등록하고 사이트맵을 제출합니다(`register-search` 스킬).
- 2026-12-13 방문 통계(GA4, Cloudflare Web Analytics)는 아직 없습니다. 붙이면 개인정보처리방침 페이지도 함께 만들어야 합니다(`setup-analytics` 스킬).
