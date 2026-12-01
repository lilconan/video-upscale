# bigmp4 클론 서비스 구축 플랜

## Context
bigmp4.com(AI 동영상 화질 개선: 확대·노이즈 제거·프레임 보간·컬러화·슬로 모션)과 기능이 동일한 서비스를 새로 만든다.
작업 디렉터리 `/Users/conanconan/video_upscale`는 비어 있는 상태이므로 처음부터 구축한다.
사용자 결정 사항: **서버리스 GPU**, **UI·옵션 구조는 bigmp4와 동일하되 모델은 2026년 기준 상위 오픈소스로 교체**, **1차는 MVP(결제·등급은 2차)**.

---

## 1. bigmp4 분석 결과 (실제 사이트 코드에서 확인한 사항)

### 1.1 프런트엔드 / API 구조 (`/htdocs/js/main.js`, 인라인 스크립트에서 확인)
- 프런트: AngularJS 1.x + jQuery + Bootstrap 3, `mediainfo.js`(브라우저에서 영상 메타 분석), `jszip`(ZIP 내부 목록 확인).
- 백엔드: `lng_dict`가 Python `json.dumps` 형식(`\uXXXX`)으로 주입되고 코드 주석이 중국어(`先向后端要 PUT 签名 url，再直传 OSS`)이므로, **Python 백엔드 + 알리바바 클라우드 OSS**로 추정된다. 같은 회사가 bigjpg / jpghd / jpgrm / idjpg를 운영한다.
- API 목록:
  | 엔드포인트 | 용도 |
  |---|---|
  | `POST /api/sign_upload` (filename, filetype) | presigned PUT URL 발급 → 브라우저가 OSS에 직접 업로드 |
  | `POST /api/task/` (conf=JSON) | 작업 생성. 응답 status: ok / user_not_exist / conf_param_error / exceed_limit |
  | `GET /api/task/{tid,tid,...}` | 상태 일괄 조회 (프런트가 **30초 간격**으로 폴링) |
  | `POST /api/task/{tid}` | 재시도 / `DELETE /api/task/{tid}`: 삭제(실패 작업은 포인트 환불) |
  | `/api/login`(로그인·가입 겸용, reg 플래그), `/api/user`, `/api/reset`, `/api/reset_active`, `/api/logout`, `/api/sn`(교환 코드) | 계정 |
  | `/api/stripe_order`, `/api/paypal_order`, `/api/payssion_order`, `/api/bill`(WeChat/Alipay QR) | 결제 |
- 작업 conf 형식:
  `{filename, type: video|gif|zip, style: photo|art, noise: -1|0|1|2|3, scale: 1|2|4, inter: 1|2|4, color: 0|1, slow: 0|1, frame_num, input: <업로드 URL>}`
  - `inter`, `slow`는 video/gif이면서 frame_num>1일 때만 적용된다.
  - slow=1이면 보간 후 원래 FPS를 유지해서 슬로 모션을 만든다.

### 1.2 과금 규칙 (그대로 재현)
- `point = ceil(frame_num × 0.1 × scale_rate × inter_rate × (color ? 1.3 : 1))`
  - `rate_map = {scale: {1:1, 2:1.3, 4:2.6}, inter: {1:1, 2:1.3, 4:1.8}, color: 1.3}`
  - 검증: 145프레임, 옵션 없음 → ceil(14.5) = 15 (스크린샷과 일치).
- 가격: 1 point = $0.02, 최소 300 point. 보너스 `{600:1.1, 900:1.2, 1200:1.3, 3000:1.4}`.
- 무료: 매월 30 point, 업로드 10MB, 해상도 3000×3000 이하, **프레임 보간·일괄 처리 불가**, 우선 처리 없음.
- 유료: 1년 유효, 업로드 100MB, 우선 처리, 보간·일괄 처리 가능.
- 결과물은 1주일 안에 자동 삭제, 작업 이력은 최근 3일만 표시한다.

### 1.3 사용 모델 추정
사이트는 모델명을 공개하지 않는다(AI Transparency 페이지도 "video super-resolution and frame interpolation networks"라고만 기재). 옵션 구조로 역추정한 결과는 다음과 같다.
- **노이즈 5단계(-1/0/1/2/3) + 스타일(사진/애니) + 배율 1/2/4** → waifu2x-ncnn-vulkan의 `-n -1..3`, `-s 1/2/4`, photo/anime 모델 구성과 정확히 일치한다. bigjpg 시절부터 쓰던 waifu2x(CUNet) 계열이거나, 같은 인터페이스를 가진 Real-CUGAN으로 보인다.
- **프레임 보간 2x/4x + 장면 전환 시 젤리 현상(FAQ에서 인정)** → RIFE 계열이면서 장면 전환 감지를 하지 않는 구성이다.
- **컬러화** → DeOldify 또는 DDColor 계열로 추정된다.
- 데스크톱 앱(61~126MB)의 크기는 ncnn-vulkan 바이너리 + 모델 파일 규모와 맞는다.

---

## 2. 우리 구성 (UI 동일, 모델 상위)

### 2.1 옵션 → 모델 매핑 (모두 상업적 사용이 가능한 라이선스)
| bigmp4 옵션 | 우리 모델 | 라이선스 |
|---|---|---|
| 사진/동영상 + 확대 2x/4x + 노이즈 5단계 | **Real-ESRGAN `realesr-general-x4v3`** (denoise strength `dn` 0~1을 5단계로 매핑: 없음=0, 낮음=0.25, 중간=0.5, 높음=0.75, 최고=1.0). 2x는 4x 출력 후 다운스케일 | BSD-3 |
| 애니메이션/만화 + 확대 + 노이즈 | **Real-CUGAN** (denoise -1/0/1/2/3이 bigmp4 옵션과 1:1로 대응), 속도 우선이면 `realesr-animevideov3` | MIT |
| 확대 "없음" + 노이즈 제거만 선택 | 위 모델로 처리한 뒤 원본 해상도로 다운스케일 | – |
| AI 프레임 보간 2x/4x | **Practical-RIFE v4.2x** + **장면 전환 감지(ffmpeg `scdet` / PySceneDetect)**: 컷 경계에서는 보간하지 않고 프레임을 복제하므로 bigmp4의 젤리 현상을 개선한다 | MIT |
| 컬러화 | **DDColor** 프레임 단위 처리 + 광학 흐름 기반 chroma 시간 평활화로 깜빡임을 억제한다. 깜빡임이 심하면 DeOldify `video` 모델로 대체한다 | Apache-2.0 / MIT |
| 슬로 모션 | 보간 후 원본 FPS로 인코딩한다. 오디오는 제거하거나 `atempo`로 늘린다 | – |

### 2.2 처리 파이프라인 (GPU 워커)
```
다운로드(R2) → ffprobe → ffmpeg 프레임 디코드
 → [컬러화] → [노이즈 제거/확대] → [장면 분할 → RIFE 보간]
 → ffmpeg 인코딩(H.264/H.265, 원본 오디오 mux, slow면 FPS 유지)
 → 업로드(R2) → 콜백으로 상태 갱신
```
- 확대를 보간보다 먼저 수행해서 보간 오차가 확대되지 않게 한다. 고해상도 RIFE는 `scale=0.5` 옵션으로 비용을 줄인다.
- 메모리 관리: 프레임을 디스크에 모두 풀지 않고, 청크 단위(예: 64프레임)로 ffmpeg pipe 스트리밍을 수행한다.
- GIF는 같은 파이프라인을 쓰고 gifski 또는 ffmpeg palettegen으로 다시 인코딩한다. ZIP은 이미지마다 확대·컬러화를 수행한 뒤 다시 ZIP으로 묶는다.

### 2.3 시스템 아키텍처
- **웹**: Next.js (App Router, TypeScript) + Tailwind. bigmp4와 동일한 단일 페이지 구성(업로드 목록, 설정 모달, 진행률 표시, 전후 비교 슬라이더, FAQ, 요금 모달)을 구현한다.
  - 브라우저에서 `mediainfo.js`로 width/height/FrameCount/FPS/duration을 분석하고, 포인트 미리 계산과 한도 검사를 수행한다(서버에서도 ffprobe로 재검증).
- **API**: Next.js Route Handlers. 엔드포인트는 bigmp4와 같은 의미로 구성한다(`/api/sign_upload`, `/api/task` CRUD, `/api/user`).
- **DB**: Postgres(Neon 또는 Supabase) + Drizzle ORM. 테이블: `users`, `point_ledgers`(지급량·잔여량·만료일, 30 point 월 지급), `tasks`(conf, status, cost, output_urls, error, timestamps).
- **스토리지**: Cloudflare R2(S3 호환, egress 무료). presigned PUT으로 직접 업로드하고, lifecycle 규칙으로 7일 뒤 자동 삭제한다.
- **GPU**: Modal. `@app.function(gpu="L4")` 워커를 쓰고, 웹이 `spawn`으로 작업을 넣은 뒤 워커가 완료 시 웹훅(HMAC 서명)으로 상태를 갱신한다. 무료/유료 우선순위는 Modal 함수 두 개(동시 실행 수가 서로 다름)로 분리한다.
- **인증**: Auth.js(이메일 매직링크 + Google). 비로그인 사용자도 업로드는 가능하지만, 처리를 시작할 때 로그인을 요구한다.
- **포인트 차감**: 작업 생성 시 트랜잭션으로 차감하고, 실패한 작업을 삭제하면 환불한다(bigmp4와 동일).
- **i18n**: next-intl로 ko/en부터 시작한다(bigmp4는 19개 언어를 지원한다).

### 2.4 디렉터리 구조 (신규)
```
video_upscale/
  web/                 Next.js 앱
    app/[locale]/page.tsx        메인(업로드·작업 목록)
    components/SettingsModal.tsx  파일 형식·노이즈·확대·보간·컬러화·슬로 모션
    lib/points.ts                 calc_point / rate_map (bigmp4 공식 그대로)
    lib/limits.ts                 무료/유료 한도
    app/api/sign_upload, app/api/task, app/api/webhook/modal
    db/schema.ts
  worker/              Modal 앱 (Python)
    app.py                        Modal 함수·이미지 정의, 모델 가중치 Volume 캐시
    pipeline/{probe,decode,encode}.py
    models/{esrgan,cugan,rife,ddcolor}.py
    pipeline/scene.py             장면 전환 감지
  docs/bigmp4-analysis.md         이 분석 결과
```

---

## 3. 구현 단계
1. **워커 단독 검증(로컬 CLI)**: `worker/`에서 각 모델을 단일 영상에 적용하는 CLI를 만든다. 샘플 영상(bigmp4 데모 원본 `demo.zip`과 같은 성격의 클립)으로 품질과 속도를 측정한다.
2. **Modal 배포**: 가중치를 Volume에 캐시하고, 콜드 스타트 시간과 1분 길이 1080p 영상의 처리 시간·비용을 측정한다. 이 측정값으로 포인트 단가가 원가를 넘는지 확인한다.
3. **웹 MVP**: 업로드 → 설정 모달 → 포인트 계산 → 작업 생성 → 폴링(5초 간격) → 결과 다운로드와 전후 비교 슬라이더를 구현한다.
4. **계정·포인트**: 로그인, 월 30 point 지급, 차감·환불, 작업 이력(3일), 한도 검사(10MB / 3000px / 보간 잠금)를 구현한다.
5. **GIF·ZIP 일괄 처리, 슬로 모션, 재시도/삭제**를 구현한다.
6. **(2차)** Stripe 결제(300/1080/1560/임의 수량 + 보너스), 유료 등급, 우선 처리 큐, 다국어 확장, 블로그(SEO), 콘텐츠 정책 페이지를 구현한다.

---

## 4. 검증 방법
- `lib/points.ts` 단위 테스트: 145프레임·옵션 없음 = 15, 4x+4x보간+컬러화 등 조합이 bigmp4 공식과 같은 값을 내는지 확인한다.
- 워커 통합 테스트: 짧은 테스트 클립에 대해 각 옵션 조합의 출력 해상도·FPS·프레임 수·오디오 유지 여부를 ffprobe로 검사한다. slow=1이면 FPS는 원본과 같고 길이는 inter배가 되어야 한다.
- 장면 전환이 있는 클립으로 보간했을 때 컷 경계에 블렌딩 프레임이 생기지 않는지 확인한다.
- 브라우저 E2E(Playwright): 업로드 → 설정 → 시작 → 완료 → 다운로드까지의 흐름과 한도 초과 시 경고를 확인한다.
- 같은 입력을 bigmp4 결과물과 나란히 놓고 화질을 비교한다(가능하면 무료 30 point로 bigmp4 결과도 확보한다).

## 5. 리스크
- 컬러화의 시간적 일관성(깜빡임)이 가장 어려운 부분이다. MVP에서는 이미지·짧은 클립 위주로 출시하고 점진적으로 개선한다.
- 4x 확대 + 4x 보간의 긴 영상은 GPU 시간이 크게 늘어나므로, 원가 측정 후 rate_map 값을 조정해야 할 수 있다.
- bigmp4의 브랜드·문구·디자인 자산을 그대로 복제하지 않는다. 기능과 옵션 구조만 동일하게 구현하고, 이름·로고·카피는 자체 제작한다.
