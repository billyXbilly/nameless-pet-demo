# 클레이 버디 — v9.1 (교차검수 P0 수정: Evolve with this 원자적 저장 · 소품 실표면 밀착 접지 + 얼굴 가림 방지 · 저신뢰 매칭 안내 + 대비 보정 · 별/잎 베벨·노멀·조명)

무광 클레이 생명체가 사진으로 가져온 물건을 삼키며 진화하는 3D 토이. **펫은 말을 못 하지만(대사 없음) 게임 UI·안내·라벨은 쉬운 영어로 친절하게** 안내한다.
**브랜치:** `chips/v9.1` (`chips/v9.0` `d8e138f`에서 분기 — `main` `cf2d4cb` · `chips/v7.1` · `andrew/v7.1` · `mash/v7.1` · `chips/v8-glb` · `chips/v8.1` ~ `chips/v8.8` · `chips/v9.0` 보호 브랜치 전부 그대로)
**프리뷰 URL:** https://nameless-pet-demo-git-chips-v91-billyxbilly.vercel.app/ (브랜치 `chips/v9.1` → Vercel 슬러그 `chips-v91`)
**클레이 라이브러리 12종 검수 화면:** https://nameless-pet-demo-git-chips-v91-billyxbilly.vercel.app/?claylib=preview
**이전(v9.0):** https://nameless-pet-demo-git-chips-v90-billyxbilly.vercel.app/
**라이브(v7):** https://nameless-pet-demo.vercel.app/ (서버비 0원 · 전부 온디바이스)

## v9.1에서 바뀐 것 — 앤드류 `v9.0` 교차검수 우선 수정 3건 + 매쉬 피벗 검수 기준

앤드류 `v9.0` 교차검수(우선 수정 3건)와 매쉬 피벗 기준(얼굴 가림 방지 · 본체색 대비 · 흡수 일관성)을 `chips/v9.1`에 반영했다. `main` 등 보호 브랜치 변경 없음, `chips/v9.1`만 push, 0원·온디바이스 그대로. `.glb` 모델 파일은 손대지 않았다(내일 순정 3종 추출 대기).

### 1) [P0] `Evolve with this` 원자적 저장 & 관찰 상태 경합 수정 (`src/app.js`, `src/pet.js`)
- **원인:** `clayEvolveWith`가 아이템을 먼저 `absorbed`로 표시하고 `genome`은 `pet.startEvolve`의 0.42 s 스왑 순간에야 바꿨다. 그 사이 `saveSoon`(400 ms)·`pagehide` 저장이 겹치면 **아이템은 consumed인데 genome은 이전 단계**로 저장돼 새로고침 후 아이템만 사라졌다. 또 `Evolve with this`는 `body.observed = true`만 직접 켜서 관찰 이력·뇌 알림을 건너뛰었다.
- **수정 — `absorbIntoPet(target, {via})` 하나로 통합:** 관찰(`observed` + `brain.notify('observed')` + 관찰 로그) → 아이템 `absorbed`/`consumed` → `pet.commitEvolve(nextGenome)`(genome·features·stage·ancestors를 **그 자리에서** 갱신, 스왑은 0.42 s 연출만) → **`saveState()` 1회 즉시**(대기 중 debounce 취소)를 **한 번의 동기 상태 갱신**으로 묶었다. `Evolve` 버튼 경로도 같은 함수를 쓴다. `updateAbsorbFx` 완료·`onEvolved`의 추가 저장 제거.
- **관찰 이력 일관화:** `observedTotal` + `observationLog`(최근 24건, `via: 'gaze' | 'clay-evolve' | 'evolve-button'`)를 `getState()`에 노출하고 저장/복원에도 포함(`data.obs`).
- **검증(프리뷰):** `_clayEvolveWith` 직후(프레임 진행 전) `saveCount +1`, 저장본 `genomeStage 1 · features ['crown'] · spec consumed=true·observed=true·absorbed=true` 동시 확인 = `sync atomic OK`. **애니메이션 도중 새로고침 0 / 0.12 / 0.30 / 0.45 / 0.66 s** 5회 모두 `stage 1 · feature 유지 · attached 동일 · 아이템 consumed` 복원(5/5 OK). `Evolve` 버튼 경로도 저장 `+1` → 0.12 s 새로고침 복원 OK. 커밋 전 460 ms 창(아이템만 떨어짐) 새로고침은 `stage 0 · 아이템 바닥에 미소비로 유지` = 손실 없음.

### 2) 소품 부착면 떠 보임 해소(정확 접지 + 실표면 밀착) & `Leaf` 얼굴 가림 방지 (`src/clayProps.js`, `src/genome.js`)
- **원인 1 — AABB 패딩:** `Box3.setFromObject`는 회전한 부품의 *로컬 박스 꼭짓점*을 변환해 실제 모양보다 큰 상자를 만든다 → 바닥을 `min.y=0`으로 정규화해도 실제 최저 정점은 +0.03~0.10 위. **원인 2 — 부위별 `embed`(0.05~0.16)가 소품 로컬 단위**라 소켓 스케일(~0.3)을 곱하면 0.01 수준으로 줄어 사실상 안 박혔다. **원인 3 — 평평한 바닥 + 둥근 머리**라 가장자리(림)가 떠 있었다.
- **정확 접지 `tightBox3()`:** 서브트리 모든 정점을 행렬로 직접 변환해 최소/최대를 잰다(회전 포함). `buildClayProp` 정규화와 `buildClayAttach` 회전 후 중심·바닥을 이 값으로 계산 → **12종 전부 `localMinY 0` (최대 |오차| 0)**.
- **실표면 시팅 `seatClayNode()`:** 부착물의 하단 30% 접촉 정점들이 **소켓 법선(−n) 방향으로 실제 몸체 메시에 레이캐스트**한 간격을 재서, 최악 접촉 간격이 `−0.015`(월드 유닛, 살짝 눌린 클레이)이 되도록 홀더를 −n으로 이동한다. 오버행(몸통 옆면·어깨에 닿는 히트)은 법선 정렬(`dot ≥ 0.45`)과 낙차(`< 0.13·W`)로 제외하고, 함몰은 소품 높이의 50%로 제한. 헤드 스케일 캡은 `min(refDim·0.30, W·0.30)`으로 줄여 왕관이 머리 모서리를 넘지 않게 했다. glb 3종 + 절차 몸체 모두 적용.
- **얼굴 가림 방지:** 헤드 소켓을 **얼굴 평면 뒤 `faceZ − 0.24·W` · |x| ≤ `0.30·W` · 눈높이 + `0.10·W`** 로 클램프(소켓 법선도 위쪽 80%로 세움)하고, 시팅 후 부착물 정점이 얼굴 보호 박스(눈·입 영역 + `z ≥ faceZ−0.06·W`)에 들어오면 눈선 위로 들어올리는 가드(`guardLift`, 실측 전 케이스 0). `FaceRig` 앵커는 부착물을 붙이기 **전** 깨끗한 몸체에서 먼저 계산하도록 순서를 바꿨다.
- **검증(프리뷰, 3종 펫 × 5종 소품 = 15조합):** 최악 접촉 간격 **−0.0150 ~ +0.0079** (v9.0 같은 지표: crown +0.1104 · flower +0.1145 · leaf +0.1376 · star +0.1392 · mug +0.1321 → 모두 ≤ 0.008). `seatGapBefore→seatGap` 예: Pebble+Leaf `+0.1376 → −0.0139`, Pebble+Flower `+0.1145 → −0.0150`, Pebble+Crown `+0.1104 → +0.0079`(50% 함몰 상한). 얼굴 가림: 카메라 10방향(방위 −50°~+50° × 높이 2단)에서 눈·입 앵커 3점 + 5×5 얼굴 격자 = **280광선/조합, 15조합 4,200광선 전부 가림 0**.

### 3) 저신뢰 매칭 UX + 배경/그림자 찌꺼기 억제 + 본체색 대비 보정 + 별/잎 베벨·노멀·조명 (`src/clayMatcher.js`, `src/clayPreview.js`, `src/camera.js`, `src/clayProps.js`)
- **저신뢰 안내(`LOW_CONFIDENCE = 0.25`):** `confidence < 0.25`이면 추천을 단정하지 않는다 — 피커 부제·스캔 팁 **`Not sure · Pick a shape`**, 메타 칩에서 `· best fit` 제거(`Flower`만), 초록 `Best` 점·`best` 클래스 숨김. 사용자가 모양을 탭하면(`userPicked`) 곧바로 `Tap a shape`/`· best fit` 규칙으로 돌아간다.
- **대표색 정확도:** 팔레트 투표에서 알파 `<170`(페더/헤일로) 제외, **컷 외곽 1px 이웃이 투명한 픽셀 가중 0.35**, 어둡고 무채색인 그림자/외곽 찌꺼기(`s<0.10 & l<0.34`) 가중 0.22, 밝은 무채색 배경 잔여(`s<0.08 & l>0.88`) 가중 0.25.
- **본체색 대비 보정(매쉬 기준):** OKLab 색차(`srgbToOklab`·`oklabDelta`)로 대표색과 현재 펫 몸색(`genome.color`)을 비교해 **ΔE < 0.13**이면 명도(몸색 반대 방향)·채도·명도를 단계적으로 올려 **가장 먼저 ΔE ≥ 0.14에 닿는 값**으로 보정(`ensureBodyContrast`). 예: 합성 파란 머그 `#86a0cb` on Pebble `#8A9EB0` → ΔE 0.0391 → **`#b9cbea` ΔE 0.1498**, Green Block `#A3AF97` → `#6991ca` ΔE 0.1504, 이미 먼 색(빨간 머그·Seed)은 무변경.
- **별/잎 질감:** `puffExtrude`가 `ExtrudeGeometry`(비인덱스)의 면 노멀을 **위치 용접(면적 가중)** 해 베벨 층 사이 평평한 패싯을 없앴다(`weldSmoothNormals`). `star` bevel `0.155→0.175`·`bevelSize 0.125`·`bevelSegments 16`·`curveSegments 18`, `leaf` `bevelThickness 0.155`·`bevelSize 0.115`·`bevelSegments 16`·`curveSegments 36`, 두 소품 재질 `roughness 0.88 · envMapIntensity 0.88 · bumpScale 0.026`으로 반사 완화(다른 10종은 0.84/1.0 유지). 12종 합계 **152,480 tris**(star 6,084→15,044 · leaf 14,088→18,952).

### 4) 버전 표기·회귀 검증 (`index.html`, `src/app.js`, `src/claylib_preview.js`)
- `<title>Clay Buddy · v9.1</title>` · `versionTag '9.1'` · 저장 `v '9.1'` · `?claylib=preview` 제목 `Clay Buddy · v9.1 · Clay Library`.

### v9.1 검증 요약 (프리뷰 URL — 데스크톱 1280×800(라이브러리 1600×1000) · 모바일 390×844)
- `npm run build` 성공. 프리뷰 **HTTP 200**, `title Clay Buddy · v9.1`, `versionTag 9.1`, 콘솔 에러 **0** · pageerror **0** · 4xx/5xx **0**(전 스테이지 합산), 가로 오버플로 0(클레이 라이브러리·데스크톱·모바일).
- **회귀:** `?claylib=preview` 12종 `localMinY 0` · roughness 0.80~0.88 · metalness 0 · bump true, 라벨 뷰포트 안. `Clay Match!` 12종 알약 교체 12/12(추천 유지). `Save clay item` → 방에 클레이 토이, `Evolve with this` → `Clay item · Mug` 배지·`itemConsumed`·`primaryMatches`·스쿼시&바운드 정착. 저장/복원 `persistence.equal true`(데스크톱·모바일), 새로고침 후 `v 9.1`. 레거시 복셀 경로(`clay=null` → Flat/Normal/Plump + `Finish (1 photo)`) 그대로 동작(`single` 7,940 복셀). 모바일 겹침 0px²·전 셀 뷰포트 안·12/12 교체·진화·복원 OK.
- **산출물 `downloads/nameless-pet-demo-v9.1/`:** `01-grounding-leaf-flower-crown.png`(Pebble+Crown/Flower/Leaf 접촉 간격 before→after·seatGapMin·clamped·guardLift·occlusion 수치) · `02-no-face-occlusion.png`(Leaf on Pebble/Blocky/Seed, 가림 0/280광선) · `03-low-conf-picker.png`(합성 파란 머그 → `Not sure · Pick a shape`, Best 없음, 대비 보정 `#86a0cb→#b9cbea`) · `04-evolve-atomic-reload.png`(진화 직후/새로고침 후 + 타임라인 경합 표) · `05-star-leaf-closeup.png`(v9.0 vs v9.1 별·잎 클로즈업) · `verify-report.json` · `raw/`(claylib-1600 · desk/mob 스크린샷 · ground/occl 컷 · evolve-before/after 등).

### 정직한 한계 (v9.1)
- **평평한 바닥 + 둥근 머리**의 기하 한계로, 넓은 소품(Crown 등)은 림 접촉을 맞추려면 높이의 ~42~50%가 클레이에 박힌다(함몰 50% 상한). 그래서 v9.0보다 왕관·꽃 등이 "머리에 눌린" 모습으로 보일 수 있다 — 떠 보임을 없앤 대가다.
- 밀착 수치는 **레이캐스트 접촉 정점 기준**(법선 정렬 ≥0.45, 낙차 <0.13W 로 오버행 제외)이다. 몸 밖으로 넘치는 정점은 간격 계산에서 빠진다.
- 얼굴 가림 검증은 **헤드 슬롯 5종 소품 × 3종 펫**의 정지 자세·10 카메라 방향 기준이다. 측면·뒷면 슬롯(2·3번째 진화)과 실기기·실물 사진은 미검증.
- 저신뢰 임계 0.25는 `top.score − second.score`(score=exp(−1.8·distance)) 기준 경험값이고, 실루엣 휴리스틱 자체는 여전히 분류기가 아니다(파란 머그 → Flower/Mug 0.037 vs 0.0375, confidence 0.001 → 저신뢰 안내).
- 4,200광선 가림 테스트·시팅 레이캐스트는 헤드리스 SwiftShader 기준이며, 실기기 성능(빌드 시 레이캐스트 ~160회/소품)은 미측정.
- `05-star-leaf-closeup.png`의 v9.0 컷은 `downloads/nameless-pet-demo-v9.0/01-clay-library-12.png`의 같은 진열 크롭이다.

---

## (이전) v9.0에서 바뀐 것 — 각진 복셀 대신 "고퀄 매트 클레이 소품 라이브러리 + 사진 대표색 매핑(클레이 융합)"

우영님 2027-01-02 22:03: `"뭔가 더 이상해지고 있는것같은데. 아예 고퀄로 가면 비용이 발생하나? 캐릭터 그래픽을? 클레이 펫 개념 도입하고, 클레이 특성상 주변 물건과 더 잘 합해지고."` → 제안(① 기본 펫 고퀄 클레이 3종 + ② 미리 만든 고퀄 클레이 소품 라이브러리 + 색 추출)에 `"오케"` 확정. **0원·온디바이스** 그대로, 질감·곡선·톤이 `.glb` 클레이 펫과 100% 어울리는 매끈한 클레이 소품을 사진 1장으로 매칭한다.

### 1) 고퀄 매트 클레이 소품 라이브러리 12종 (`src/clayProps.js` — 신규)
- **12종:** `mug`(통통한 머그컵 + 매끈한 C자 손잡이 + 안쪽 림) · `bottle`(둥근 물병 + 뚜껑·밴드) · `pen`(둥근 펜 + 캡·클립) · `book`(둥근 모서리 책 + 크림 속지·책갈피) · `ball`(통통한 공 + 포인트 띠·단추) · `box`(라운드 큐브/리모컨 + 포인트 버튼) · `hat`(클레이 비니 + 롤 챙·꼭지) · `crown`(둥근 미니 왕관 + 구슬 5개) · `flower`(5잎 통통한 꽃 + 꽃술) · `star`(둥근 베벨 별 5각 + 중앙 돔) · `leaf`(통통한 잎사귀 + 잎맥) · `headphones`(클레이 아치 헤드밴드 + 둥근 이어컵·쿠션).
- **절차 지오메트리:** 고세그먼트 `LatheGeometry`(48~56) · `TubeGeometry`(64~72) · 베벨 `ExtrudeGeometry`(bevelSegments 10, 둥근 폴리곤 필렛) · `RoundedBoxGeometry`(seg 6~8) · `SphereGeometry`(32~48) · `CapsuleGeometry` 조합 + `computeVertexNormals()`, 균일·고밀도 메시(스무딩 없음, `flatShading:false`). **복셀(`N=28`)·저세그먼트 각진 도형 없음.**
- **공통 클레이 재질:** `MeshStandardMaterial` · `roughness 0.84`(0.80~0.88 범위) · `metalness 0` · `envMapIntensity 1.0` · **256² 캔버스 범프(다중 옥타브 점토 요철 + 미세 입자 + 손자국 링 5개, 타일링)** `bumpScale 0.032`. 펫 방과 같은 `RoomEnvironment`(envIntensity 0.52) + 같은 스튜디오 조명(hemi 0.40 · key 0.92 · fill 0.32 · rim 0.18)이라 빛 반사·부드러움이 `.glb` 클레이와 맞는다.
- **정규화:** `(primaryColor, accentColor, options) → THREE.Group` — 최대 변 = 1.0, 바닥 y=0, x/z 중앙, +Z 정면. 같은 빌더를 ① 라이브러리 진열 · ② 방에 떨어지는 클레이 토이(0.62월드 유닛) · ③ 펫 소켓 부착(`buildClayAttach`, 부위별 회전 + 0.05~0.16 살짝 박힘)에 공통 사용. 지오메트리는 12종 캐시(공유) + 인스턴스별 재질.
- **실측(프리뷰 `?claylib=preview`):** 12종 합계 **138,656 tris** (mug 17,128 · crown 19,648 · flower 14,880 · leaf 14,088 · bottle 12,880 · pen 11,192 · hat 9,328 · box 9,096 · book 9,084 · headphones 8,608 · ball 6,640 · star 6,084). 전 12종 `roughness 0.84 · metalness 0 · bumpMap true`.

### 2) 사진 1장 → 대표색 2색 + 실루엣 비율 자동 매칭 (`src/clayMatcher.js` — 신규)
- **색:** 탭 누끼 RGBA(alpha≥140)만 사용 → 배경 제외, 픽셀을 색상/채도/명도 버킷에 **빈도×채도** 가중 투표(≈26k 샘플) → 1순위 버킷(이웃 같은 색상 버킷 약간 혼합)이 **메인색**, 1순위와 색거리(색상·명도·채도) 0.24 이상인 버킷 중 `비중×(0.55+거리)` 최대가 **포인트색**. 둘 다 클레이 파스텔로 정규화(채도 ≈0.16~0.42, 명도 ≈0.60~0.86, 색상 유지), 포인트색이 없으면 따뜻한 클레이 아이보리 `#F4E9D4`(메인색이 이미 아이보리면 형제색).
- **실루엣:** `tall = bboxHeight/bboxWidth`, `solidity = area/convexHullArea`, `circularity = 4π·area/perimeter²`(Moore 외곽선 추적, 대각 √2) → 12종 손튜닝 프로파일과 가중 거리(`W_TALL 1.00 · W_SOL 1.15 · W_CIRC 1.00`)로 순위 → 1순위 자동 선택.
- **실측(테스트 사진 `work/glb-v82/photo-mug.png`, AI 탭 누끼 1장):** features `tall 1.0 · solidity 0.9049 · circularity 0.6412` → 1순위 **`mug`**(distance 0.0359), 2순위 `flower`(0.0386), 3순위 `box`(0.2692) → 메인 `#CD8D86`(붉은 머그 → 클레이 더스티 로즈) · 포인트 `#F4E9D4`(ivory).
- **합성 실루엣 노드 테스트(`work/clay-v9/test_matcher.mjs`):** 원→ball · 정사각/와이드 박스→box · 가늘고 긴 막대→pen · 돔→hat · 5잎→flower · 뾰족 별→star · 아치+이어컵→headphones · 세로 책→book · 병→bottle · 왕관 톱니→crown.

### 3) 스캔 Flow 개편 — `Clay Match! · Tap a shape` 클레이 피커 (`src/clayPreview.js` 신규 · `index.html` · `src/camera.js` · `src/style.css`)
- 사진 1장 누끼(`1/3 · Front` 미리보기)가 끝나면 **기존 Flat/Normal/Plump 깊이 선택·`Done`·`Finish (1 photo)`·브러시 도구를 숨기고**(`data-flow="clay"`, 코드는 그대로 보존) 클레이 스튜디오 화면으로 전환.
- **3D 프리뷰:** 오버레이 안 두 번째 WebGL 스튜디오(`#clay-preview-canvas`, 알파 렌더러 + 펫 방과 같은 조명·접촉 그림자)가 추천 소품을 천천히 흔들며 보여주고, 교체 시 팝인(0.70→1). 헤더 `Clay Match!` / `Tap a shape`, 스캔 팁 `Clay Match! Tap a shape`, 상단 메타 `Mug · best fit` + 매칭 2색 스와치.
- **파츠 그리드:** 12종 알약형 버튼(4×3, 모바일 390×844에서 격자 119px·버튼 35px). 각 셀에 매칭 2색 점, 추천 1순위 자동 선택(주황 링) + 초록 `Best` 점.
- **액션:** `Save clay item`(방에 클레이 토이로 떨어뜨림) · `Evolve with this`(떨어진 클레이 토이를 펫이 흡수·융합). `Re-tap`으로 다른 물건 다시 선택.
- **검증(프리뷰):** 데스크톱 1280×800·모바일 390×844 모두 `flow clay`, 12셀, 레거시 컨트롤 숨김, 가로 오버플로 0. 모바일에서 **12종 전부 한 번씩 탭 → 12/12 즉시 교체**(propId·3D 프리뷰 propId·선택 셀 일치, 추천 `Best` 유지). 모바일 겹침 면적 `save/evolve vs Re-tap 0px² · grid vs save 0px²`, 전 셀 뷰포트 안.
- **저장/복원:** 아이템은 `clay:{propId, primaryColor, accentColor, scale}` + `analysis.propId/primaryColor/accentColor/clayScale`로 저장, 펫 특징은 `features[].propId/primaryColor/accentColor/clayScale`. 새로고침 후 `propId·색 2개·scale·적용 스케일·부착 슬롯·메시 수`가 **완전 동일**(데스크톱·모바일 `persistence.equal true`). `Save clay item`으로 저장한 미소비 아이템도 새로고침 후 같은 propId/색/size/tris로 복원.

### 4) 클레이 융합(Evolve) — 스쿼시&바운스 안착 + 전용 프리뷰 모드 (`src/genome.js` · `src/objects.js` · `src/pet.js` · `src/app.js` · `src/claylib_preview.js`)
- **융합:** `deriveGenome`이 클레이 아이템의 `propId/2색`을 특징에 저장하고 **선호 소켓**(왕관·모자·꽃·별·잎·머그·병·펜·박스·헤드폰=head, 책·공=side; 비어 있을 때)을 고른다. `buildClayFeature`가 `buildClayAttach`로 그 소켓에 **바닥을 살짝 박아** 앉히고(헤드 소켓은 법선을 위쪽으로 55% 섞어 비스듬히 꽂히지 않게), `pet.js`의 `updateEvolve` 스왑 순간 새 클레이 특징에 `arrive`를 붙여 **0.95s 동안 0.20→1로 솟아오르며 착지 스쿼시(±20%)·바운드 후 정착**. 스케일 상한은 기존 glb 경로의 소켓 캡 유지(실측 Pebble 0.394 · Blocky 0.278 · Seed 0.302월드 유닛 — 몸을 가리지 않음). 이후 기존 `featureSway` 스프링으로 흔들린다.
- **실동작 검증(프리뷰):** 데스크톱 — 사진→`Crown` 탭→`Evolve with this` → `sawSettling true`, `settleScale` 0.296→0.548→0.701→0.816→…→1 관측, 부착 `{slot:'head', propId:'crown', primary #cd8d86, accent #F4e9d4, appliedScale 0.394}`; `Clay item · Crown` 배지; 아이템은 consumed. 모바일 — 같은 흐름으로 `mug` 부착(`appliedScale 0.395`).
- **`?claylib=preview`:** 베이지 스튜디오(`#F5EFE6`, 펫 방과 같은 조명·바닥 그림자)에 12종을 4×3(세로 3×4)으로 진열, 각 소품 아래 이름·한 줄 설명 라벨(3D 투영), 상단 `Clay Library · 12 smooth matte-clay props · v9.0`, 하단 `?claylib=preview · 100% on-device · matte clay: roughness 0.84 · metalness 0`. `window.__clayLib.getState()`로 검수.
- **흐름 보존:** 클레이 흐름에서 `Done`·`Finish (1 photo)`·깊이 픽커만 숨기고, `clay=null`로 되돌리면 기존 `Flat/Normal/Plump` + `Finish (1 photo)` 복셀 경로가 그대로 동작(프리뷰에서 `single` 복셀 객체 빌드 확인, 7,940 복셀).
- `<title>Clay Buddy · v9.0</title>` / `versionTag '9.0'` / 저장 `v '9.0'`.

### v9.0 검증 요약 (프리뷰 URL — 데스크톱 1280×800 · 모바일 390×844)
- `npm run build` 성공. 프리뷰 **HTTP 200**, `title Clay Buddy · v9.0`, `versionTag 9.0`, 콘솔 에러 **0** · pageerror **0** · 4xx/5xx **0**, 가로 오버플로 0(클레이 라이브러리·데스크톱·모바일).
- 산출물: `downloads/nameless-pet-demo-v9.0/` — `01-clay-library-12.png`(12종 전체) · `02-mobile-clay-picker.png`(모바일 390×844 클레이 피커) · `03-pets-clay-fusion.png`(Pebble+왕관 · Blocky+머그 · Seed+꽃) · `04-reload-persistence.png`(새로고침 전/후) · `verify-report.json` · `raw/` (desk-picker-mug/crown · mob-picker-crown · fusion 3종 · reload-before/after 등).
- 비교 이미지(03 융합 합성판)는 실제 앱의 `clayEvolveWith` 경로로 만든 3개 클로즈업 컷을 나란히 붙인 것이고, 버튼(`Evolve with this`) 실동작은 데스크톱(Crown)·모바일(Mug)에서 별도 검증.

### 정직한 한계 (v9.0)
- **실물 사물 AI 분류기가 아니다.** 실루엣 비율 휴리스틱(tall·solidity·circularity 3개)이라 머그와 꽃처럼 비슷한 비율이면 1·2순위 점수 차가 0.003(테스트 사진: mug 0.0359 vs flower 0.0386)까지 붙는다. 그래서 추천은 첫 추측일 뿐이고 **12종 알약을 탭해 바로 바꾸는 UX가 전제**다(12/12 교체 검증). 손잡이 구멍이 안 뚫린 실루엣·긴 잎사귀 등은 다른 소품으로 추천될 수 있다.
- **미세 점토 범프는 캔버스 256² 절차 텍스처**(다중 옥타브 + 손자국 링)를 `bumpMap`으로만 쓴 것이라 근접하면 손자국 무늬가 반복되고, 실제 조각 클레이 같은 스컬프팅 디테일·노멀맵은 아니다(`bumpScale 0.032`로 은은하게).
- **클레이 색은 파스텔로 끌어올린 대표 2색**이라 원본 사진의 형광·금속·무채색은 부드러운 클레이 톤(채도 0.16~0.42, 명도 0.60~0.86)으로 바뀐다. 포인트색이 뚜렷하지 않으면 아이보리로 대체.
- **부착 방향은 소켓 법선 + 손수 정한 회전값**(`CLAY_ATTACH`)으로, 펫 모델의 원래 장식(Blocky의 테라코타 뚜껑, Seed의 컵, Pebble의 등지느러미)과 겹치거나 옆으로 비스듬히 설 수 있다. 스케일 캡 때문에 Seed·Blocky에서는 작게 보인다.
- **실기기 카메라 미검증** — 검증은 헤드리스 Chromium(SwiftShader) + 파일 업로드 사진 1장(`photo-mug.png`) 기준이고, 실물 촬영·모바일 카메라 권한·성능은 미측정. `?claylib=preview` 모바일 세로는 3×4 진열(라벨 작게)로 동작.
- 융합 합성 이미지(03)의 Blocky·Seed 컷은 카메라 UI를 거치지 않고 같은 `clayEvolveWith` 함수를 디버그 훅으로 호출해 만든 컷이다(버튼 경로 자체는 데스크톱·모바일에서 검증).

---

## (이전) v8.8에서 바뀐 것 — 앤드류 `v8.7` P0(1장 저장 깊이) + 매쉬 `v8.7` 2건 + 사진 1장 깊이 선택 프로토타입

### 1) [P0] 단일 사진 저장/복원 깊이 `+60.8%` 버그 수정 (`src/multiview3d.js`, `src/objects.js`, `src/app.js`)
- **원인(앤드류):** 새로고침 복원은 `packViews`가 저장한 128×128 정규화 래스터로 다시 만드는데, 그때 **`extentX`가 저장되지 않아** 복원된 뷰의 `extentX`가 `undefined`였다. `single` 깊이 반지름 `singleR = 0.30·extentX + 0.13`이 `extentX ?? 1`로 계산돼 얇은 물체도 기본값 `0.43`(두툼)으로 부풀려졌다.
- **수정:** `normalizeView`가 **`extentX`·`extentY` 둘 다**(월드 단위, 최장 실루엣 변 = 1) 계산 → `packViews`가 정규화 래스터 옆에 **정확한 double 값**으로 저장 → `unpackViews`가 복원. **v8.7 이전 저장분(extent 없음)** 은 128² 캐논 마스크 **bbox에서 재계산**(`viewExtent`). 이제 `single` 깊이는 extents와 `depthPreset`만으로 결정된다.
- **검증(Node 재현 + 프리뷰 실동작):** 얇은 물체(세로 1 : 가로 0.35 스타디움, 1장 경로)에서 v8.7은 `size.z 0.283 → 0.421 (**+48.8%**)`, 복셀 `2,298 → 3,140`로 재현. v8.8은 `0.468 → 0.468`(**차 0.000**), 복셀 `3,412 → 3,412`(**Δ 0**) · 레거시(extent 없는 저장) 폴백도 동일값. 프리뷰에서 실제 사진 1장으로 만든 Flat/Normal/Plump 3개 모두 새로고침 전후 `size x/y/z 차 0.000`, 복셀 차 **0**.

### 2) [신규 프로토타입] 사진 1장 클레이 깊이 선택 `Flat / Normal / Plump` + `Finish (1 photo)` (`index.html`, `src/camera.js`, `src/multiview3d.js`, `src/style.css`)
- **UI:** `1/3 · Front` 누끼 미리보기에 **파스텔 클레이 알약 3버튼 `Flat / Normal / Plump`**(기본 `Normal`)와 **`Finish (1 photo)`** 버튼을 추가. 안내 팁 `Pick a depth, then Finish (1 photo)`. 2/3·3/3 촬영과 `Done`(다음 컷으로) 흐름은 그대로 — 깊이 선택은 1/3 미리보기에서만 보이고 2/3 미리보기에서는 숨겨진다.
- **깊이 계산:** 1장 부풀림은 실루엣 가장자리에서의 거리 d에 대해 반지름 R인 클레이 단면 `z(d) = sqrt(2Rd − d²)`. 실루엣 최대 내접 반지름 `dmax`를 재서 가장 깊은 부분이 목표 깊이/높이 비율 `T`에 닿도록 `R` 결정 → **`Flat T=0.40` · `Normal T=0.72` · `Plump T=1.00`**(zmax는 복셀 도메인 ±0.5로 상한, 얇은 물체의 Plump는 깊이 1.0×를 꽉 채움).
- **저장/복원:** `analysis.depthPreset`·`depthRatio`로 저장되고 새로고침 때 같은 프리셋으로 재구성(기본 Normal, v8.7 이전 저장분은 Normal).
- **검증(프리뷰, 같은 사진 1장 = 얇은 펜 모양 누끼):**

| 프리셋 | 목표 T | 실측 `z` | 실측 z/y | 복셀 |
|---|---|---|---|---|
| Flat | 0.40 | 0.282 | **0.428** | 3,632 |
| Normal | 0.72 | 0.471 | **0.714** | 5,674 |
| Plump | 1.00 | 0.657 | **0.995** | 7,444 |

  x 0.283·y 0.660은 세 프리셋 동일(실루엣은 그대로, 깊이만 변화). 노드 합성 4형상(0.35·0.55·0.7 얇기, 넓은 1×0.5)에서도 `Flat 0.357~0.428 / Normal 0.709~0.714 / Plump 0.924~1.000`. 저장→복원 후 3개 모두 정확히 동일(위 1항).

### 3) 배틀 HP 바 내부 채움 대비 상향 (`src/style.css`) — 매쉬 `v8.7`
- `You` 채움을 연한 금색→주황에서 **딥 오렌지→코랄**(`#ffa23a → #f25c2a`)로, `Foe`를 연파랑→중간파랑에서 **선명한 블루**(`#5aa2f5 → #2f5ce0`)로, 트랙을 `rgba(70,58,46,0.26)` + 더 진한 안쪽 그림자로 바꿔 채워진 정도가 한눈에 읽히게 했다.
- **실측(프리뷰, 전투 중 채움 44~80% 프레임의 실제 스크린샷 픽셀 평균):** 트랙 빈 부분 RGB `218,211,202 → 201,194,185`. `You` 채움 `255,180,87 → 248,132,58`(트랙 대비 휘도비 1.19 → **1.43**), `Foe` 채움 `145,175,246 → 76,132,235`(1.46 → **2.05**). 모바일 390×844 (`141×11px`)·데스크톱 1280×800 (`293×11px`) 모두 확인.

### 4) Pick 확정 직후 점프 최고점 하트·별 높이 보정 (`src/glbface.js`) — 매쉬 `v8.7`
- `happy` 무드 레이어를 **하트 `y 0.40 → 0.30`**, 왼쪽 반짝이 `0.30 → 0.25`, 오른쪽 위 반짝이 `0.42 → 0.30`으로 낮췄다.
- **실측(프리뷰, Pick 확정 첫 점프 최고점 프레임 고정 `pickT 0.167~0.200 · hopY 0.289~0.300`, 화면 최상단 레이어의 상단 y):** 모바일 390×844 **322.7 → 328.2px**, 데스크톱 1280×800 **99.2 → 107.6px**, 와이드 1920×959 **124.2 → 134.9px** (하트만 보면 322.7→328.6 / 114.8→124.5 / 143.3→159.6). 전 화면에서 잘림 없이 상단 여백 100px 이상.

### 5) 소규모 안전 가드 (`src/camera.js`, `src/app.js`)
- **3축 불일치 null 빌드 가드(앤드류):** `onCapture`가 성공 여부(`true/false`)를 돌려주고, 뷰가 교차해 복원이 **null이면 완료음을 재생하거나 오버레이를 닫지 않고** `Could not build it. Tap Photo to try again` 안내와 함께 `1/3 · Front`로 되돌린다(샷 초기화). 검증: 서로 교차하지 않는 front/side 뷰로 `finish()` → `directOnCaptureReturn false`, `open true`, `stage view`, `shots 0`, 재생된 소리 목록에 `chime` 없음.
- **복원 메타데이터:** 저장분에 뷰가 3개지만 하나가 깨져 2뷰로 재구성된 경우에도 `method/viewsUsed/nViews/voxelCount`는 **재구성 결과 값**을 유지한다(저장된 라벨 덮어쓰기 방지).
- `<title>` **`Clay Buddy · v8.8`** / `versionTag '8.8'`.

### v8.8 검증 요약 (프리뷰 URL, 1280×800 · 390×844 · 1920×959)
- `npm run build` 성공. 프리뷰 **HTTP 200**, `title Clay Buddy · v8.8`, `versionTag 8.8`, 콘솔 에러 **0** · pageerror **0** · 4xx/5xx **0**, 가로 오버플로 0(데스크톱·모바일).
- 2샷 회귀: Front 미리보기 `Done` → `2/3 · Side (90°)` → 미리보기에서 깊이 선택 숨김 확인 → `Done` → `3/3 · Top (from above)` → `Done` → `hull2`(2-view) 정상 생성.
- 산출물: `downloads/nameless-pet-demo-v8.8/` — `01-single-depth-selector.png`(모바일) · `01b-desktop-single-depth-selector.png` · `02-single-depth-comparison.png` · `03-single-reload-check.png` · `04-battle-hp-contrast.png`(모바일) · `04b-desktop-battle-hp-contrast.png` · `05-pick-jump-apex-heart.png`(모바일) · `05b-desktop-pick-jump-apex-heart.png` · `verify-report.json` · `depth-node-test.json` · `v87-vs-v88.json` · `baseline-v87-apex.json` · `baseline-v87-hp.json` · `verify_v88.py`.

### 정직한 한계 (v8.8)
- **깊이는 여전히 1장 대칭 추정**이다(실제 깊이 스캔 아님). 목표 T(0.40/0.72/1.00)는 합성 형상으로 보정한 값이고, 얇은 테스트 물체 실측은 0.428 / 0.714 / 0.995. 복셀 `N=28`이라 ±1복셀 ≈ 3.5% 단위 오차가 남고, Plump는 ±0.5 복셀 도메인 상한 때문에 깊이 1.0×를 넘지 못한다.
- **v8.7 이전 저장분(extent 없음)** 은 캐논 마스크 bbox로 재계산하므로 1px 반올림(≈1.5% 이하) 차이가 날 수 있다(테스트 얇은 물체에서는 정확히 일치).
- **점프 최고점 고정 프레임 측정**은 헤드리스 SwiftShader 3개 뷰포트에서 `opening.update`를 `pickT≈0.165`에 멈춰 실측한 것. 매쉬가 본 '화면 최상단에 닿는' 순간은 v8.7 기준선에서도 상단 여백 99~322px로 재현되지 않아, 개선 폭은 최상단 레이어 +5.5 / +8.4 / +10.7px이다.
- **HP 대비**는 색상·채도·트랙 명도를 올린 것이고, 채도 높은 주황은 휘도 자체가 높아 WCAG 휘도비로는 1.43(파랑 2.05)이다. 스크린샷 육안 구분은 확실하다.
- 깊이 프리셋은 `single`(1장) 경로에만 적용된다(2·3장 Visual Hull은 그대로). 실기기 카메라·실물 촬영은 미검증.

---

## (이전) v8.7에서 바뀐 것 — 앤드류 · 매쉬 `v8.5/v8.6` 교차검수 확실한 버그 5건

### 1) 빈 누끼 `0px` `Done` 가드 (`src/camera.js`, `src/style.css`)
- **증상(앤드류 P0):** 누끼 미리보기에서 `- Erase`로 물체를 전부 지워 마스크가 비어도 `Done`이 눌려 빈 이미지가 저장되고 다음 뷰(`Side`/`Top`)로 넘어갔다.
- **수정:** 마스크 전경 픽셀이 **`MIN_CUT_PX = 24`px 미만**(`analyzeLasso`의 `trustMask` 최소치와 동일)이면 ① 미리보기 `Done`(`#scan-use`) **비활성**(`disabled`+`aria-disabled`+회색) ② 안내 문구 **`Draw or tap an object first`**(+ `- Erase`가 활성이었으면 `+ Add`로 자동 전환) ③ `pending.view`/`rawView`를 **옛 값으로 이어받지 않고 `null`로 폐기**(기존엔 `view || p.view`로 이전 뷰가 살아남았음) ④ `usePending()` 진입 시 **마스크 면적을 다시 검사**해 클릭·키·직접 호출도 차단 ⑤ `finish()`에서도 `view`가 있는 샷만 통과.
- **검증(프리뷰, 1280×800, 온디바이스 AI 누끼):** `front` 프리뷰 마스크 **8,745px** → `- Erase` 스윕 → **3px**(<24) · `doneDisabled true` · `tip 'Draw or tap an object first'` · `pending.view/rawView = null` · `brush 'add'` 자동 전환. 비활성 `Done` 위치를 실제 마우스로 클릭 + JS `click()` + `usePending()` 직접 호출 → **샷 0 · 여전히 `1/3 · Front` · preview**. `Undo` → **647px** 복원 · `Done` 활성 → 정상 저장 → `2/3 · Side (90°)`. Side 샷에서 다시 전부 지우면 **0px** · `Done` 비활성 · `2/3 · Side (90°)`에 정지(`Top` 미진입).

### 2) 스캔 `Front · Side · Top` 공통 스케일 비율 보존 (`src/multiview3d.js`, `src/camera.js`, `src/objects.js`)
- **증상(앤드류 P0):** `camera.js`가 사진마다 `normalizeView`를 따로 호출(뷰 bbox 높이 → 64px)해, 복셀 격자 `±0.5` 밖으로 나가는 넓은 축이 잘려 `W180 H120 D160` 물체가 **1:1:1 큐브**로 나왔다(`Top` +28.2% 왜곡도 같은 원인).
- **수정:** 카메라는 **원본 픽셀 뷰(`rawView`)를 그대로** 넘기고, `reconstructFromViews`가 **모든 뷰의 가장 긴 실루엣 변 길이를 64px = 1 월드 단위로 매핑하는 공통 스케일(`sharedScaleFor`)** 을 한 번만 계산해 각 뷰를 자기 bbox 종횡비·중심 그대로 정규화한다. `packViews`도 같은 공통 스케일로 저장해 새로고침 복원이 동일한 비율을 재현한다. 미리 정규화된 뷰(Demo 3종·기존 저장분)는 그대로 통과.
- **검증(Node 합성 + 프리뷰 페이지 합성, 480×360 원본 크롭):**
  - 가로 긴 박스 `180×120×160` → v8.7 `x:y:z = 0.990 : 0.660 : 0.858` = **1.500 : 1.000 : 1.300**(기대 1.500/1.333, X **0.0%** · Z **−2.5%**) vs v8.6 `0.660:0.660:0.660` = 1:1:1(X −33.3% · Z −25.0%).
  - 납작한 넓은 물체 `240×100×140` → v8.7 `1.65:0.66:0.99` = **2.50 : 1.00 : 1.50**(기대 2.40/1.40, +4.2%/+7.1%) vs v8.6 1:1:1(−58.3%/−28.6%).
  - 세로로 긴 `100×200×100` → `0.33:0.66:0.308`(X 0% · Z −6.6%), 정육면체 `150³` → 1:1:1 유지.
  - **Demo 회귀 없음:** `bottle` 5,668 · `box` 7,280 · `mug` 4,844 복셀(v8.6과 동일), 2-view 5,033 / 5,760 / 4,548. 레거시 `back` 뷰는 그대로 안전 강등(`hull2`).
  - **앱 실동작(프리뷰, AI 누끼 3샷):** `hull3`, `viewsUsed [front,side,top]`, 배지 `3-photo 3D · AI cutout · coffee mug`, 크기 **`x 1.707 : y 0.660 : z 0.831`** → 새로고침 후 `viewsPacked` 복원 크기 **동일(차 0.000)**.

### 3) `FaceRig` 모바일 `2×2` 그리드 + 방향 통일 + `sleepy` `Zz` (`src/facerig_preview.js`, `src/facerig.js`, `src/style.css`)
- **모바일 세로 390×844:** `?facerig=preview&model=blank`가 한 줄 4마리라 `calm`·`sleepy`가 화면 밖으로 잘리던 것을, 화면비 **<0.82(세로 폰)** 에서 **2×2 그리드**로 전환(위 `calm | angry`, 아래 `happy | sleepy`). 정면 롱렌즈 카메라(`fov 24`, `(0,0,14)`)로 네 얼굴이 **모두 같은 카메라 방향**을 보고, 라벨 카드는 각 펫 아래에 3D 투영으로 배치. 넓은 화면(1280×800)은 기존 한 줄 그대로.
- **검증(프리뷰 390×844, blank-blue-pebble.glb):** `layout grid-2x2` · 얼굴 박스 `calm x17.7–180.8 y189.3–300.2` · `angry x209.2–372.3 y189.3–300.2` · `happy x17.7–180.8 y543.8–654.7` · `sleepy x209.2–372.3 y543.8–654.7` → **4/4 `inFrame true`**. 테스트 블롭도 `grid-2x2` 4/4 `inFrame`. 단위 테스트 **13/13**(모바일·데스크톱, 신규 `sleepy_clean_zz_mark` 포함).
- **`sleepy` `Zz`:** `facerig.js`에 **크림색 채움 + 소프트 토프 외곽선의 3D `Zz` 평면 2장**(큰 `Z` 오른쪽 위, 작은 `z` 아래)을 추가, `sleepy`에서만 보이고 천천히 떠다닌다(`zzOp 1 · zzVisible true`). 감긴 아치 눈(`lidOp 1`)은 그대로. 세로 화면 솔로 확대도 좁은 폭에 맞게 카메라가 물러난다.

### 4) 페이지 제목·버전 표기 통일 (`index.html`, `src/app.js`)
- `<title>` **`Clay Buddy · v8.5` → `Clay Buddy · v8.7`**, 디버그 `versionTag` **`8.6` → `8.7`**. 검증: 데스크톱·모바일 모두 `document.title = 'Clay Buddy · v8.7'`, `versionTag '8.7'`.

### 5) Battle 머리 위 아이콘 정리 + 선택 직후 하트 높이 (`src/glbface.js`)
- **배틀 아이콘(매쉬):** `angry` 무드 레이어 7겹(핏줄+번개+미니 핏줄+스파크+김 2+불꽃)이 머리 위에서 겹치던 것을 **최우선 1개(메인 핏줄 `vein`)** 만 남김(떨림·불끓기·스쿼시는 유지). 검증: 모바일 배틀 `t=5.02s` 양쪽 파이터 모두 `expr angry`, 보이는 레이어 **`['vein']` 1개**.
- **하트 높이:** `happy` 무드의 `heart` 레이어를 `y 0.54 → 0.40`으로 낮춤. 검증: 모바일 펫 선택 직후 `happy` 재생 중 하트 상단 화면 y ≈ **332px**(390×844, 상단 여백 332px) → 잘림 없음. 승자 `happy` 레이어(별·하트·볼터치)는 그대로.

### v8.7 검증 요약 (프리뷰 URL, 1280×800 · 390×844)
- `npm run build` 성공. 프리뷰 **HTTP 200**, `title Clay Buddy · v8.7`, `versionTag 8.7`, 콘솔 에러 **0** · pageerror **0** · 4xx/5xx **0**, 가로 오버플로 0(데스크톱·모바일). 산출물: `downloads/nameless-pet-demo-v8.7/` (스크린샷 16장 + `verify-report.json` + `aspect-node-test.json`).
- 핵심 스크린샷: `01-erase-empty-done-disabled.png` · `02-hull3-aspect-check.png` · `02b-aspect-new-vs-old-34.png` · `03-mobile-facerig-2x2.png` · `03c-mobile-facerig-sleepy-zz.png` · `04-mobile-battle-clean-icons.png` · `05-mobile-after-pick-heart.png`.

### 정직한 한계 (v8.7)
- **비율 정확도는 복셀 격자 해상도에 좌우된다:** `hull3`는 `N=30`이라 얇은 축(납작한 물체의 Z 등)에서 ±1복셀 ≈ 4~7% 오차가 남는다(위 flat 사례 +7.1%). 여전히 공통 스케일은 **세 사진을 비슷한 거리에서 찍었다는 가정**이고, 각 뷰 중심은 자기 bbox 중심이다. 오목면·손잡이 구멍 등 Visual Hull 한계는 그대로.
- **기존 저장 오브젝트는 옛 비율 유지:** v8.7 이전에 저장된 `viewsPacked`는 이미 뷰별 정규화된 래스터라 공통 스케일을 되살릴 수 없다(새 스캔부터 적용).
- **넓은 물체는 이전보다 커진다:** 최종 스케일은 기존대로 높이 `0.66` 기준이라 가로 긴 물체(실사 머그 스캔 `1.707 : 0.660 : 0.831`)는 펫 폭의 ~2.6배가 된다(`colliderR` 상한 0.46 유지). 최장변 상한이 필요하면 후속 조정 가능.
- **FaceRig 2×2는 화면비 <0.82에서만**(세로 폰·세로 태블릿). 데스크톱은 기존 한 줄. `Zz`는 `FaceRig` 루트에 붙은 평면 2장이라 크리처와 함께 회전한다(빌보드는 아님).
- **하트 잘림 재현:** 헤드리스 390×844에서는 `v8.6` 프레이밍에서도 하트 상단이 화면 밖으로 나가는 장면을 재현하지 못했다. 매쉬 지적대로 `y 0.54 → 0.40`으로 낮추고 실측 여백(332px)을 확인한 것까지가 검증 범위다.
- **기존 단위 테스트 1건 flake:** `calm_blink_happens_and_recovers`(v8.5부터 있던 무작위 깜빡임 타이밍 임계 테스트)가 데스크톱 1회 실패 후 재실행 3/3 및 최종 검증 13/13 통과. v8.7에서 손대지 않음.
- `angry` 무드가 1개 레이어로 줄어 **배틀 밖에서 화날 때(펫 툴픽 등 ~2초)** 도 같은 단일 핏줄이 보인다.

---

## v8.6에서 바뀐 것 — 우영님 "정면·측면·위에서 찍고 짜집기(아이폰 누끼처럼)" + 매쉬 v8.4 교차검수 2건

### 1) 스캔 3번째 축을 `Top`(위에서 찍기) 직교 3축 `Front · Side · Top`으로 전환 (`src/multiview3d.js`, `src/camera.js`, `src/objects.js`)
- **축 매핑:** front `(X, Y)` · side `(−Z, Y)` · **top `(X, −Z)`** — 위(−Y)에서 내려다본 실루엣이 복셀 격자의 **X-Z 평면을 실제로 깎는다**(`sampleCanon(top, X, -Z)`). 위 사진의 오른쪽 = +X, 위쪽 = −Z(물체 앞면이 위 사진 아래쪽에 오는 표준 직교 투영).
- **가이드 라벨 일치:** `1/3 · Front` → `2/3 · Side (90°)` → **`3/3 · Top (from above)`**, 팁 `Last one — point the camera down at the top`. 3번째(탑) 샷에서는 직전 side 실루엣 고스트를 숨기고 링만 표시(위에서 찍을 때 세로 실루엣 고스트가 오해를 주지 않게).
- **색상 투영:** `top` 뷰가 위쪽 면(ny>0.02)을 칠하고, 안 보이는 바닥면은 top을 거울 반사해 추정. `back` 뷰·컬러 블리드는 제거하고 보이지 않는 뒷면은 기존처럼 front 미러 블리드.
- **2장 경로 유지:** Front+Side만 있으면 기존처럼 `hull2`(z 방향 대칭 압출), 1장이면 `single`. 예전 localStorage에 저장된 `back` 뷰는 조용히 무시되어 `hull2`로 재구성된다(크래시 없음).
- **Demo 샘플 갱신:** `bottle`(윗면 원)·`box`(윗면 직사각형=hw×hd)·`mug`(윗면 컵 림 원+손잡이 스텁) 모두 `[front, side, top]`을 만들고 `viewsUsed: [front,side,top]`. 배지도 `Demo sample · 3-view`(hull3) / `Demo sample · 2-view`(hull2)로 그대로 정직하게 유지.

### 2) 쉼터 구조물 비율 축소 + 수면 위치를 구조물 옆 열린 바닥으로 (`src/structures.js`, `src/app.js`, `src/pet.js`)
- **스케일:** 데스크톱 `1.00 → 0.68`, 세로 모바일 `0.86 → 0.62`. 기본 `blue_pebble` 기준 쉼터 폭이 펫 폭의 약 **2.0배 → 1.2~1.5배**(화면 폭 기준 수면 시 1.20배/모바일 1.05배)로 줄어 "옆에 놓인 작은 벤치/침대" 비율이 됐다.
- **수면(rest) 위치:** 4종 쉼터 모두 `rest`를 지붕/틀 안이 아니라 **왼쪽 앞 열린 바닥**으로 이동(`blue_pebble rest {x:-2.15,z:0.5,lift:0,yaw:0.22}` 등, × baseScale). 이제 지붕이 펫 머리나 `Zz`를 가리지 않는다. → 월드 수면 지점: 데스크톱 `(-0.28, -0.02)` · 모바일 `(-0.43, -0.13)`, 펫 위치 = 수면 지점, 화면상 펫↔쉼터 겹침 **0px²**(데스크톱·모바일 모두).
- 쉼터 회피 반경(`_pickWander`, `pickDropSpot`)도 실제 스케일(`baseScale`)을 곱해 계산하도록 수정.

### 3) 모바일 배틀 카메라 왼쪽/오른쪽 치우침 보정 (`src/app.js`, `src/battle.js`)
- **원인 2가지:** ① 세로 배틀 릭이 링 여백이 좁아 초반 하드 바운드(`0.93·ringR`)에서 펫 몸이 링 밖으로 걸쳐 화면 끝에 닿았고(기존 최소 여백 **3.6px**), ② KO된 펫이 반경 8까지 미끄러져 화면 밖으로 나갔다(기존 폴백 −8.5px). 게다가 새로 넓힌 카메라가 `OrbitControls.maxDistance=12`에 걸려 (0,5.38,13.28)→(0,4.60,11.25)로 되돌아가는 숨은 클램프가 있었다.
- **수정:** 세로(`aspect<0.8`) 배틀 카메라 `pos (0,5.38,13.28)` · `fov 58`(기존 `(0,4.40,10.72)`·56), 배틀 중 `controls.maxDistance = 16`(홈은 12 복귀), 초반 하드 바운드 `0.93 → 0.90·ringR`, KO 슬라이드 상한 `outMaxR = 2.7`(플랫폼 반경 2.5 밖으로는 나가되 프레임 안에 머묾).

### v8.6 검증 (프리뷰 URL, 데스크톱 1280×800 · 모바일 390×844, 2027-01-02)
- **빌드/배포:** `npm run build` 성공. 프리뷰 **HTTP 200**, `versionTag 8.6`, 콘솔 에러 **0** · pageerror **0** · 4xx/5xx **0**.
- **Top 직교축 수치 검증(Node, 동일 해상도 res=30 합성 뷰, 정확히 구현과 같은 마스크 샘플링):**
  - 윗면 정사각형(박스): 2-view **9,720** → 3-view **9,720** 복셀(비율 1.000 — 탑 실루엣이 사각형이면 깎는 것 없음).
  - 윗면 타원(0.30×0.15): 2-view **9,720** → 3-view **3,780** 복셀(기대치 3,780, 오차 **0%**), 부피비 **0.3889**(해석값 π·0.30·0.15/0.36 = 0.3927), 깊이(z) AABB **0.396 → 0.217 (−45%)**.
  - 윗면 L자(정사각형−한 사분면): 2-view 9,720 → 3-view **7,290** 복셀(기대치 7,290, 오차 0%, 박스 대비 정확히 **0.750**), 깎인 사분면 정점 **0개**, 남은 최대 반지름 0.41.
  - 2-view(Front+Side) 단독 → `hull2`, `viewsUsed:[front,side]` 정상. 레거시 `[front,side,back]` → `hull2`로 안전 강등. `[front,top]` → `hull2`, 1장 → `single`.
  - Demo: `bottle` 5,668 vs 2-view 6,317(−10%, 원형 탑으로 모서리 깎임) · `box` 7,280 = 7,280(동일) · `mug` 4,844 vs 5,701(−15%, 손잡이 스텁이 얇게 깎임). 모두 `viewsUsed:[front,side,top]`, `method:hull3`.
- **앱 내 3샷 실동작(프리뷰, 온디바이스 AI 누끼 3회):** `1/3 · Front` → `2/3 · Side (90°)` → **`3/3 · Top (from above)`** 라벨 축과 실제 샷 축 `front → side → top` 일치, 완료 후 `lastScan {method:'hull3', nViews:3, viewsUsed:['front','side','top']}`, 배지 **`3-photo 3D · AI cutout · coffee mug`**. 모바일에서도 2샷 후 `3/3 · Top (from above)` 가이드 확인(가로 오버플로 0).
- **v8.5 회귀(같은 사진·같은 탭):** 보정 툴바 `+ Add` 8,745 → **12,542** → `- Erase` **11,503** → `Undo` 12,542 → `Undo` **8,745(원복, Undo 비활성)** → `Re-tap`(tap 단계) → 다른 물체 **5,358** → `Done` → `2/3 · Side (90°)` — v8.5 수치와 동일. 4단계 로딩 카드(스피너·1~4 핍·경과 초·힌트·Cancel) 정상 표시. 모바일 툴바 `+ Add` 61.3×32.5 · `- Erase` 66.4×32.5 · `Undo` 56.3×32.5 · `Re-tap` 62×56 · `Done` 62×56.
- **쉼터/수면:** 데스크톱 수면 프레임 — 펫 폭 1.153 vs 쉼터 1.431(월드 **1.24배**), 화면 267.8px vs 320.2px(**1.20배**, v8.5는 화면 1.78배) · 겹침 **0px²** · 펫 화면 x 368.5~636.3, 쉼터 681.0~1001.1. 모바일 수면 — 펫 144.9px(x 24.2~169.1) vs 쉼터 151.9px(177.8~329.7) = **1.05배** · 겹침 **0px²** · `Zz`와 얼굴 온전히 보임. 4종 쉼터(blue_pebble·green_block·yellow_grain·cream_seed) 모두 지붕 밖 옆자리 수면 스크린샷 확인.
- **모바일 배틀(390×844, 카메라 정착 [0,5.38,13.28] fov 58):** 링 좌우 여백 **64.4px/64.4px**(v8.5 25.4px). 전투 구간(프리뷰 1,494프레임 연속 스윕) 펫 몸통 박스(보수적 코너 투영) 최소 좌/우 여백 **76.0 / 50.8px**(다른 판 47.2 / 72.4 / 85.5px — 모두 390px의 12~22%), KO 텀블 구간 최소 **44.6~92.6px**로 화면 안. `maxCd` 전투 중 ≤**2.21**(하드 바운드 0.90·2.42=2.18 + 1프레임), `maxCdFall` = **2.700**(상한 정확히 적용). 모바일 배틀 중 프레임 HP 바: 트랙 141.2×11px, t=6.22s You **97.2%**(137.2px) / Foe **11.8%**(16.7px) → 결과 You **50.7%** / Foe **0%**, 승자 필 `Your Pebble wins!`.
- 산출물: `downloads/nameless-pet-demo-v8.6/` 스크린샷 + `verify-report.json` + `hull3-top-axis-test.json`.

### 정직한 한계 (v8.6)
- **Top 뷰는 실루엣 기반 Visual Hull이다:** 위에서 본 한 장의 실루엣으로 X-Z 평면을 깎을 뿐, **오목면·손잡이 구멍·접힌 부분**은 여전히 복원하지 못한다(머그 손잡이 구멍은 그대로; 데모 머그는 손잡이를 위에서 본 얇은 스텁으로 근사). 또한 각 뷰를 자기 실루엣 bbox 중심으로 정렬하고 front의 픽셀 스케일을 공유하므로, **세 사진의 촬영 거리가 다르면 스케일이 어긋난다**(기존과 같은 한계).
- **안 보이는 면의 색:** 바닥면은 top 컬러를 거울 반사해 추정하고, 뒷면은 front 컬러 블리드로 채운다(진짜 뒷면 사진 없음). top이 없는 2-view는 윗면이 평균색으로 남는다.
- **레거시 저장 데이터:** v8.5 이전에 저장된 3뷰(back 포함) 오브젝트는 새로고침 시 back 뷰를 버리고 `hull2`로 재구성된다(모양은 유지되나 3번째 축 정보 손실).
- **탑 촬영 가이드:** 3/3 단계에서 직전 실루엣 고스트 없이 링만 보여준다. 위에서 내려다보는 방향 안내는 팁 문구(`point the camera down at the top`)뿐이고, 실기기 카메라 라이브 프레임에서의 탑 촬영·누끼는 헤드리스에서 검증하지 못했다(AI 탭 누끼는 사진 업로드 경로로 3샷 검증).
- **쉼터 비율 수치는 기본 `blue_pebble` 기준**(데스크톱/모바일). 다른 3종은 수면 스크린샷으로 확인했고 종별 수치화는 하지 않았다. 수면 위치는 쉼터 로컬 좌표 × baseScale이라 기기 폭/회전에 따라 월드 좌표가 조금씩 다르다.
- **모바일 배틀 여백 수치는 헤드리스 SwiftShader에서 60fps 고정 스텝으로 측정**한 값(보수적 몸통 박스 코너 투영, r=1.10×colliderR)이다. 실제 기기 60fps·고프레임에서의 체감은 미측정이고, 배틀은 난수라 판마다 최소 여백이 조금씩 다르다(관측 47~76px). 카메라 전환 애니메이션은 실기기 1초지만 헤드리스 저fps에서는 정착 대기를 따로 줬다.
- **KO 슬라이드 상한 2.7은 데스크톱에도 적용된다:** 데스크톱 배틀 카메라 자체는 변경 없고(거리 7.47), 데스크톱에서도 KO된 펫이 플랫폼 가장자리(2.5) 바로 밖(2.7)에 멈춘다.

---

## (이전) v8.5 — 표정(갭모에) + 누끼(경계·보정) 집중 디벨롭

### 1) 표정 글리프·바디 연출 (`src/glbface.js`, `src/pet.js`, `src/glbmodels.js`)
우영님 기준 **“평소엔 순하고 단순하다가 화내거나 싸우거나 기쁠 땐 엄청 과한 표정으로”**, **“디테일이 살아 있는 표정으로”**.
- **calm / idle — 순하고 잔잔하게:** 글리프 0개(그대로) + `pet.js`에 **작은 숨쉬기(기존 breath)와 느린 은은한 고개 기울임**(`calmTilt` ±0.032 rad 0.82Hz + 0.37Hz, `calmNod` ±0.018 rad)을 추가했다. 만화식 깜빡임 글리프 대신 몸이 천천히 갸웃한다.
- **angry / battle — 크기 밸런스 + 디테일:** v8.4는 분노 마크(핏줄)가 `s=1.55`로 얼굴·몸을 크게 덮었다 → **메인 핏줄 `0.78`(약 절반)로 줄여 관자놀이 쪽(x 0.34)으로 이동**하고, 그 옆에 **미니 핏줄(2갈래)·번개·지그재그 스파크(신규 `spark` 아트)·김 2개(상승 드리프트)·작은 불꽃**을 배치한 7겹 클러스터로 재구성. 움직임도 강한 떨림(사인 2중 지터, `tremble` 비례)·`pulse` 불끓기·회전 흔들림으로 강화하고, `pet.js`에서 **찌그러진 스쿼시&스트레치**(`rageSquash` ±0.042 + 기존 `rageShake*0.55`)를 더했다.
- **happy / pick / evolve — 대비 극대화:** 큰 별 + 회전 반짝이 3종 + 하트 + **발그레한 볼터치 패드 2개(신규 `blush` 아트 — 이제 얼굴 볼 위치에 정확히 붙는다)** 로 겹겹이 구성. 별·하트는 **더블 바운스**(기본 5.2Hz + 2배속 10.4Hz 두 겹 hop), `pet.js` 바디도 `joyBounce`를 7.4Hz+14.8Hz 두 겹으로 바꿔 경쾌한 두 번 튀기를 냈다. 볼터치 패드는 `world` 좌표 레이어로 분리해 점프하지 않고 볼에 붙어 있게 했다(크리처별 `GLB_KINDS.blush`: Pebble `[0.33,-0.17]` · Blocky `[0.235,0.065]` · Seed `[0.165,0.02]`).
- **sleep:** v8.4의 깔끔한 `Z z` 그대로 유지(변경 없음).
- 글리프 스프라이트는 최대 8겹(기존 5겹)으로 늘렸고 모든 아트는 256px 캔버스 텍스처 그대로(추가 에셋 0).

### 2) 재사용 3D 표정 파츠 엔진 `src/facerig.js` (+ `?facerig=preview` 증명 화면)
곧 나올 **민무늬 클레이 `.glb` 3종**에 바로 얹을 수 있는 진짜 3D 눈·입 파츠 엔진을 새로 만들었다.
- **앵커 3개:** `FaceAnchorL` / `FaceAnchorR` / `FaceAnchorMouth`. `resolveFaceAnchors(group)`가 ① 모델에 이름 있는 빈 노드가 있으면 그 월드 위치·방향을, ② 없으면 모델 표면에 앞(+Z)에서 레이캐스트해 정규 배치(눈 ±13%W, 눈높이 중앙+2%H, 입 눈높이-17.5%W)에 자동으로 놓는다. 루트 프레임은 세 앵커로 만든 기저(x=L→R, z=법선 평균)라 모델이 회전·이동해도 파츠가 표면을 따라간다.
- **평소(calm):** 초콜릿/짙은 클레이 톤 점눈 — **지름 7.0%W**(요구 6~8%), **간격 26%W**(24~28%), **돌출 0.6%W**(≤1%) (`FACE_RIG_SPEC`·프리뷰 단위 테스트로 실측), 2.6~5.4초마다 자연스러운 눈 깜빡임(눈높이 35.6%까지 감겼다 복귀).
- **화남/전투(angry):** 안쪽으로 찌푸린 눈썹(±0.44rad, 0.114W 막대) · 작아진 동공(0.90×0.78) · 흰 하이라이트 · **벌어진 입 + 이빨 바 + 송곳니 2개 + 혀** · 떨림/불끓기.
- **기쁨/진화(happy·pick·evolve 별칭):** 활짝 휜 반달 눈(`^ ^` 토러스 아크) · 반짝 하이라이트 · **분홍 볼터치 패드 2개** · 큰 웃는 입 + 혀.
- **졸림/수면(sleepy):** 감긴 곡선 눈꺼풀 · 작은 오므린 입(o). curious(한쪽 눈썹 + 동그란 입) · sulky(반쯤 감긴 눈 + 삐진 입) · ko(X 눈)도 지원.
- **overlay 기본 `false`:** 현재 얼굴이 텍스처에 그려진 통메시 `.glb` 위에서는 `FaceRig`가 생성돼 달라붙어도 `root.visible=false`로 절대 겹치지 않는다(실측: 앱 상태 `morphology.faceRig = {overlay:false, enabled:false, visible:false, source:'raycast'}`). `GLB_KINDS[idx].blank = true`인 민무늬 모델이 들어오면 자동으로 켜진다.
- **증명 ① 테스트 몸:** `src/facerig_preview.js` + `?facerig=preview`. 민무늬 클레이 대체 테스트 몸(구+발 2개, 얼굴 텍스처 없음) 4개에 rig를 올려 calm/angry/happy/sleepy를 실제 3D 파츠로 렌더하고, `window.__facerigPreview.runTests()` **11개 단위 체크 전부 통과**(파츠 24개 메시·앵커 해석·눈 지름/간격/돌출 비율·깜빡임·angry/happy/sleepy 파츠 on/off·별칭·overlay 기본 off).
- **증명 ② 실제 민무늬 `.glb`:** 같은 날 11:50 재시도로 확보된 `downloads/glb-blank/blue-pebble-blank.glb`(12.96 MB)를 gltf-transform(weld→simplify 0.09→resize 1024→webp→quantize)으로 **4.05 MB**로 줄여 `public/models/blank-blue-pebble.glb`에 넣고, `?facerig=preview&model=blank`에서 **얼굴이 텍스처에 없는 진짜 민무늬 클레이 몸 위에 FaceRig 3D 눈·입**을 얹었다. 레이캐스트 앵커가 실제 표면에 안착(실측 width 0.9919, eyeSpacingRatio 0.2601, FaceAnchorL/R (±0.129,0), Mouth (0.001,−0.161))하고, calm 점눈 → angry 눈썹·작아진 동공·하이라이트·송곳니 입 → happy `^ ^`·볼터치·웃는 입 → sleepy 감긴 눈·o 입으로 **3D 파츠가 실제로 바뀌는 것**을 캡처했다. 이 모드에서 `runTests()`는 **12/12 통과**(+ `blank_glb_rig_mounted`). 초록 각돌·크림 씨앗 민무늬 `.glb`는 아직 연결하지 않았다(각돌은 512 추출 결함으로 1/3 재생성 대기).

### 3) 누끼(탭 컷아웃) 지각적 경계 알고리즘 (`src/tapcut.js`)
- **OKLab 지각적 색차 + 에지/그라디언트 배리어:** RGB L1 거리 대신 OKLab(ΔE×100)로 색을 비교하고, 픽셀별 OKLab 그라디언트(에지 강도)를 계산해 **강한 에지 너머로 색 성장이 번지지 않게** 막았다. 붙은 두 물체의 접촉면·그림자 경계에서 멈춘다.
- **탭 기준 연결 성분 우선:** 탭이 AI 매트 안이면 그 성분, 밖이면 가장 가까운 성분(손가락 반경 내). 한 물체가 여러 조각(유리·물방울·하이라이트 구멍)으로 끊긴 경우에만 근처 조각을 흡수하되, **큰 다른 색 이웃 조각은 흡수하지 않는다**(`skippedMerge`).
- **분할 판정 3종 세트:** 성장 영역이 덩어리의 18~88%이고, 제외부 색차 ΔE≥8, 잘린 경계의 에지 강도≥6.2일 때만 분할(흰 머그의 음영 그라디언트·병 라벨 같은 한 물체 내부 색변화는 cutEdge가 낮아 분할되지 않음 — 실측 mug right cutEdge 1.8, 병 라벨 splitRatio 0.16 → 분할 안 함).
- **그림자·배경 잉여 트림:** AI 매트 바깥 **순수 배경 링**(경계 2px AA 밴드와 고그라디언트 픽셀 제외, 2~6px 바깥)을 OKLab k-means로 모델링 → 바깥 경계에서 안으로 **배경과 같은 얇은 헤일로(ΔE≤6.4, 저그라디언트, 배경보다 밝지 않은 픽셀)** 와 **같은 색조·배경 밝기의 45~95%인 캐스트 섀도**만 플러드로 제거(강한 물체 에지에서 정지). 섀도 제거는 덩어리의 45% 상한(반투명 병 보호).
- **페더 + 디프린지(edge colour decontamination):** 최종 실루엣에 1px 안쪽 페더 알파(가장자리 0.40~1.0)를 주고, 경계 픽셀 RGB를 **2px 안쪽 내부 클레이/물체 색 평균 80% + 원본 20%** 로 재구성해 배경이 섞인 테두리 색을 없앴다. 결과는 `cutoutCanvas`(RGBA 소프트 컷아웃, 프리뷰·향후 PNG 저장용) + `maskCanvas`(기존 3D 분석용 이진 마스크) 둘 다 반환. 프리뷰 `_buildPreviewCanvas`는 `cutoutCanvas`를 그대로 쓴다.

### 4) 누끼 보정 UX — `+ Add` / `- Erase` / `Undo` / `Re-tap` / `Done` (`src/camera.js`, `index.html`, `src/style.css`)
- 프리뷰 단계에 반투명 클레이 톤 알약 툴바 **`+ Add` · `- Erase` · `Undo`** 를 붙였다(쉬운 영어, 최소 버튼). 브러시 선택 시 캔버스에 손가락/마우스로 그리면 **화면 기준 일정한 22px 반경**이 크롭 공간 마스크에 적용돼 실시간으로 컷아웃 미리보기가 갱신된다.
- 손을 떼면 `analyzeLasso(..., { maskCanvas, trustMask:true })`를 다시 돌려 3D 형태·실루엣을 보정된 마스크로 다시 계산한다. **`Undo`** 는 스트로크 전 마스크 스냅샷(최대 16개)을 되돌리고, **`Re-tap`**(기존 `Tap again` 버튼)은 같은 프레임에서 다른 물체를 다시 탭, **`Done`**(기존 `Use` 버튼)은 보정된 컷아웃으로 확정한다.
- 기존 **4단계 로딩 카드**(스피너·1/4~4/4 핍·경과 초·힌트·Cancel)·워커 스레드 실행·`Demo sample · 3-view` 배지·`1/3 · Front → 2/3 · Side (90°) → 3/3 · Back` 라벨은 그대로 유지(회귀 확인).

### v8.5 검증 (로컬 dist + 프리뷰 URL, 2027-01-02)
- **누끼 정량 비교(v8.4 vs v8.5, 같은 입력·같은 AI 매트로 `cutoutAtTap` 직접 비교):**
  - 합성 `붙은 두 물체`(AI 매트가 둘을 한 덩어리로 포함): IoU **0.492 → 0.989**(왼쪽) / **0.492 → 0.969**(오른쪽), 옆 물체로 번진 픽셀 **17,657 → 0** / **17,640 → 50**, 잔여 배경 픽셀 278 → 0, 경계색-내부색 ΔE 19.14 → 0.25 / 0.56, 페더 알파 픽셀 596개.
  - 합성 `오브젝트 + 바닥 그림자`(AI 매트가 둘을 합쳐 포함): IoU **0.489 → 0.985**, 그림자 잔여 **14,599px → 0px**, 잔여 배경 2,208 → 0.
  - 합성 `AI 매트 헤일로(2px 팽창)`: IoU 0.9626 → **0.9703**, 잔여 배경 248 → **118(-52%)**, 경계색 ΔE(배경까지) 0.56 → **20.22**, haloMix 0.294 → 0.895.
  - 실제 `mug.jpeg`(2개 머그, 실제 ORMbg 매트): 왼쪽 면적 11,368 → 11,042(-2.9%), 잔여 배경 2,755 → **2,461(-11%)**, 경계-내부 ΔE 5.67 → **4.52** / 오른쪽 11,404 → 11,011(-3.4%), 잔여 배경 2,470 → **2,163(-12%)**, ΔE 8.43 → **6.42**. 빠진 픽셀은 경계 1px 헤일로·섀도 조각(윤곽 손상 없음).
  - 실제 `bottle.jpeg`(투명 생수병, 실제 ORMbg 매트): 면적 12,171 → 9,495(-22%), 그림자 1,789px·헤일로 703px 제거, 잔여 배경 4,520 → 4,198. 투명 유리 내부의 반점 구멍은 여전히 남음(한계 참조) — `+ Add`로 메울 수 있다.
- **브러시 실동작(로컬 Playwright):** 머그 프리뷰 8,745px → `+ Add` 드래그 **12,012px** → `- Erase` 드래그 **10,812px** → `Undo` **12,012px** → `Undo` **8,745px(원복)** → `Re-tap` 후 tap 단계 복귀 → 다른 물체(병) 재탭 → `Done` 후 `2/3 · Side (90°)`로 진행. 콘솔 에러 0 · pageerror 0.
- **표정·FaceRig:** 프리뷰 URL에서 3종(데스크톱 1280×800) calm/angry/happy 스크린샷 + `?facerig=preview` 테스트 몸 라인업·단독(calm/angry/happy/sleepy) 및 `?facerig=preview&model=blank` 민무늬 `.glb` 라인업·단독 스크린샷, `runTests()` 11/11(테스트 몸)·12/12(민무늬 glb) 통과. 앱 상태 `faceRig.overlay=false, visible=false` 확인. 배틀 중 angry 클러스터·승자 happy 캡처 포함.
- **모바일(390×844):** 가로 오버플로 0, 누끼 미리보기 툴바·`Re-tap`/`Done` 배치 정상.
- 산출물: `downloads/nameless-pet-demo-v8.5/` 스크린샷 + `verify-report.json`.

### 정직한 한계 (v8.5)
- **누끼는 여전히 SAM급 프롬프트 분할이 아니다:** ORMbg 매트 + OKLab 색 성장/에지 배리어/그림자 트림 조합이다. **같은 색끼리 에지 없이 붙은 두 물체**는 분리할 수 없고, **투명 유리·물·심한 반사체**(bottle.jpeg)는 내부에 배경 비슷한 구멍이 남는다(브러시로 보완). 헤일로 트림은 흰 머그처럼 배경과 대비가 낮은 흰 물체의 윤곽을 먹지 않도록 보수적으로(ΔE≤6.4·저그라디언트·배경보다 밝지 않은 픽셀만) 제한했기 때문에 합성 헤일로의 21%는 남았다.
- **분할 판정은 임계값 기반:** ΔE≥8·경계 에지≥6.2·비율 18~88% 조합은 합성·실사 4종으로 맞춘 값이다. 접촉면이 흐릿한 실사 사진이나 아주 작은 물체(덩어리의 18% 미만) 옆에 붙은 경우는 분할되지 않고 통째로 잡힐 수 있다(이때는 `- Erase`로 지우면 된다).
- **3D FaceRig 민무늬 `.glb` 실물 검증 범위:** `?facerig=preview&model=blank`로 민무늬 파란 넙적이(`public/models/blank-blue-pebble.glb`, 4.05 MB)에 얹는 것은 확인했지만, ① 게임 본편(`GLB_KINDS.blank=true` 경로)에서의 자동 오버레이는 아직 모델 교체 전이라 미검증, ② 초록 각돌(512 추출 찢김 결함)·크림 씨앗(나뭇가지 분리) 민무늬 `.glb`는 앵커·자세 캘리브레이션이 필요해 연결하지 않았다. ③ 파츠는 클레이 재질이지만 현재 모델의 텍스처(회색 반점)는 추출 원본 그대로다.
- **glb 페인트 얼굴과 2D 글리프의 공존:** 기존 통메시 `.glb`는 얼굴이 텍스처에 박혀 있어 angry/happy의 눈·입 자체는 여전히 안 바뀐다(2D 글리프 + 몸 연출로 표현). 진짜 3D 눈·입 변화는 FaceRig가 민무늬 `.glb`에서 켜질 때부터다. 볼터치 패드 위치(`GLB_KINDS.blush`)는 스크린샷 보고 세 종에 맞춘 값이라, 모델 교체 시 재보정이 필요할 수 있다.
- **브러시 크기·Undo 깊이:** 브러시는 화면 기준 22px 고정 원형이고, Undo는 스트로크 단위 최대 16개. 편집 후 재분석(`analyzeLasso`)은 3/4단계와 같은 파이프라인이라 큰 사진에서도 수십 ms 수준이나, 저사양 실기기 지연은 미측정이다.
- **프리뷰 배포 검증(최종 커밋 기준, Playwright 1280×800 + 390×844):** 프리뷰 URL **HTTP 200**, `versionTag 8.5`, `.glb` 3종 ready, 콘솔 에러 **0** · pageerror **0** · 4xx/5xx **0**, 산출물 스크린샷 48장. 표정 3종 × calm/angry/happy(+sleepy)·배틀 angry/승자 happy, `?facerig=preview` 테스트 몸 11/11·민무늬 `.glb` 12/12 단위 테스트 통과, 누끼 미리보기 면적 8,745 → +Add 12,542 → -Erase 11,503 → Undo 12,542 → Undo 8,745(원복) → Re-tap → 다른 물체 5,358 → Done → `2/3 · Side (90°)`, 모바일 가로 오버플로 0, `Demo sample · 3-view` 배지 정상, 배틀 `Foe Pebble wins!` 확인. (헤드리스 SwiftShader에서 배틀 1판이 ~60초 걸리고 `glLost`플래그가 1 찍히는 경우가 있어 배틀·데모 배지는 새 컨텍스트에서 단독 재시도로 검증했다 — 수치는 `downloads/nameless-pet-demo-v8.5/verify-report.json`.)

---

## (이전) v8.4 (HP 바 복원 · Evolve! 완료 피드백 · 수면 Zz 정리 · 부착물 균형 · 배틀 템포)
무광 클레이 생명체가 사진으로 가져온 물건을 삼키며 진화하는 3D 토이. **펫은 말을 못 하지만(대사 없음) 게임 UI·안내·라벨은 쉬운 영어로 친절하게** 안내한다.
**브랜치:** `chips/v8.4` (`chips/v8.3` `6e45107`에서 분기 — `main` `cf2d4cb` · `chips/v7.1` `676ef90` · `andrew/v7.1` `d879087` · `mash/v7.1` `711cf76` · `chips/v8-glb` `8ed8e31` · `chips/v8.1` `2a0dea8` · `chips/v8.2` `094b009` · `chips/v8.3` `6e45107` 는 그대로)
**프리뷰 URL:** https://nameless-pet-demo-git-chips-v84-billyxbilly.vercel.app/ (브랜치 `chips/v8.4` → Vercel 슬러그 `chips-v84`)
**이전(v8.3):** https://nameless-pet-demo-git-chips-v83-billyxbilly.vercel.app/
**라이브(v7):** https://nameless-pet-demo.vercel.app/ (서버비 0원 · 전부 온디바이스)

## v8.4에서 바뀐 것 — 앤드류·매쉬 `chips/v8.3` 교차검수 5건

### 1) [P0] 배틀 HP 바 복원 (`src/style.css`) — 앤드류 원인 규명
- 원인: `.hp-col`이 세로 flex 컬럼인데 `.hp-track`에 `flex: 1`이 걸려 있어 세로 축(flex-basis: 0)이 0px로 접혔다. → **`flex: 0 0 11px; height: 11px`**로 고정.
- 트랙 대비 보강: 배경 `rgba(70,58,46,0.09)` → `0.17`, 안쪽 그림자 + `0 0 0 1px rgba(90,72,52,0.20)` 헤어라인 테두리, 게이지에 옅은 안쪽 하이라이트/그림자. 크림 배경에서도 주황(You)/파랑(Foe) 게이지가 선명하다.
- 배치 보정: 데스크톱에서 HP 바(`top:22px`)가 우상단 Look/Sound/Talk 버튼 페이드아웃과 겹쳐 보이던 것을 **`top:56px`**(승자 필 `66→100px`)로 내려 모바일과 같은 높이로 통일 — 배틀 중 상단 겹침 없음.
- 실측: 데스크톱 1280×800 — 양쪽 트랙 **293×11px**, 전투 중(5.02s) 게이지 `49.4% / 62.6%`(실제 HP 47.7 / 62.6), 종료 후 `0% / 2.1%`(실제 HP 0 / 2.1), 승자 필 `Seed wins!` 표시. 모바일 390×844 — 양쪽 **141.2×11px**, 전투 중 `37.2% / 81.1%`, 종료 후 `0% / 17.2%`, `Seed wins!`. 전투 중·종료 후 모두 높이 11px·opacity 1.

### 2) [P0] 진화 완료 피드백 — `Growing...` 고착 해소 (`src/pet.js`, `src/app.js`, `src/style.css`)
- 원인: `updateUI()`가 이벤트 때만 불리고 진화 종료(`evolveCharge` → `idle`) 시 아무도 호출하지 않아, `Growing...` 문구가 화면에 그대로 남았다(Scan을 다시 열어야 다른 문구로 바뀜). 완료를 알리는 상태·문구도 없었다.
- 수정: `Pet.updateEvolve()`가 끝나는 순간 `hooks.onEvolveDone` 호출 → `app.js`가 **`Evolved!`** 배너를 띄운다(호박색 강조, 14.5px 800, `hintPop` 팝 애니메이션, `.hint.evolved`). **2.0초 뒤** 타이머로 `updateUI()`를 다시 불러 다음 안내로 자연 전환: 다른 먹이가 준비돼 있으면 `Tap Evolve to grow!` → 3단계 완료면 `All grown up! Try Battle` → 먹이가 없으면 `Tap Scan to add a toy`.
- 추가 정리: 흡수 연출을 1.15s → **0.5s**로 줄여 교체 비트(0.42s)에 물건이 펫 안으로 완전히 사라진 뒤 성장이 마무리되게 했다(완료 배너 순간 흡수 물건 `consumed:true, hidden:true`). 또 소비된(consumed) 물건을 `physics.bodies`에 남겨 두고 세던 탓에 진화 직후 `Your buddy is looking at the toy...`가 뜨던 것도 `!b.consumed` 기준으로 고쳐 `Tap Scan to add a toy`가 나오게 했다.
- 실측(데스크톱·모바일 동일): `Tap Evolve to grow!` → 클릭 0.28s 뒤 `Growing...` → 진화 종료 순간 **`Evolved!` (class `evolved` true, 14.5px, `rgba(255,242,208,0.97)`)** → 1.15s 뒤에도 `Evolved!` → 2.5s 뒤 `Tap Scan to add a toy` (`evolved` false, 13px). 3분 이상 고착 없음.

### 3) [P1] 수면(`Zz`) 연출 정리 (`src/pet.js`, `src/symbols.js`)
- 원인: `.glb` 펫의 수면 표정(`GlbFace`의 손그림 `zz` 아트 — 깔끔한 `Z z`)이 이미 떠 있는데, `pet.js`의 `cradle` 상태가 `symbols.zzz()`로 **픽셀 스프라이트 Z 3개**를 추가로 띄웠다. 그 스프라이트(`symbols.js` `GRIDS.z`)는 7×7 칸 대부분이 외곽선(O)이라 **갈색 네모 상자 안의 픽셀 Z**로 보였다.
- 수정: 픽셀 Z 스프라이트는 **절차적(비-GLB) 폴백 얼굴에서만** 띄우도록 가드(`face.kind !== 'glb'`). `.glb` 3종은 `GlbFace`의 `Z z` 단일 연출만 남는다. 폴백용 `z` 그리드도 크림색 Z에 얇은 타우프 외곽선으로 다시 그렸다.
- 실측: 수면(`cradle`, `expr/faceExpr sleepy`, `faceKind glb`) 중 `_symbols.items.length === 0` — 픽셀 스프라이트 0개. 스크린샷에서 갈색 네모 Z 없이 `Z z`만 보임(데스크톱·모바일).

### 4) [P1] 진화 부착물 크기 상한·재질 밸런스 (`src/genome.js`)
- 크기 상한: `.glb` 실측 치수 기준으로 `buildGlbCreature`에서 부착물 AABB 최대 변을 제한한다 — `head ≤ min(0.34 × 몸 최대변, 0.40 × 몸 너비)`, `side ≤ min(0.34 × 몸 최대변, 0.45 × 몸 높이)`, `back ≤ 0.30 × 몸 최대변`. 상한을 넘으면 홀더 원점(표면 앵커) 기준으로 스케일을 줄여 몸에 더 납작하게 붙는다.
  - 실측(몸통 로컬 AABB): **Blocky 머리 뚜껑** `0.416×0.383×0.459` → **`0.251×0.224×0.287`** (적용 스케일 0.607, 몸 너비 0.82의 31% — 이전 51%), **Pebble 옆 패드** `0.231×0.312×0.230` → **`0.178×0.244×0.184`** (스케일 0.791, 몸 높이의 40% — 이전 51%), **Seed 머리 컵** `0.218×0.202×0.238` 그대로(몸 너비의 30%).
- 톤/광택: `pastelize` 기본값을 더 크림 쪽으로(`mix 0.34→0.44`, `maxS 0.27→0.23`, `minL 0.52→0.56`, `maxL 0.84→0.86`). Blocky 뚜껑의 테라코타 혼합 0.55→0.35. 부착물 재질 `roughness 0.95→0.97`, `metalness 0`, `envMapIntensity 0.9→0.82`로 무광 클레이 본체에 맞춤(실측 예: `rough 0.97 / metal 0 / env 0.82`, 색 `#d5c7bb`·`#bec2d1`·`#d2c3b2`).
- 흡수 연출(위 2번)으로 Demo 샘플(머그·박스·병)이 진화 완료 시점에 펫을 가리지 않고 사라진다.

### 5) [P1] 배틀 템포 개선 (`src/battle.js` `CFG`)
- 한 판을 좌우하는 시간값 조정: 초반 링 유지·HP 하한 `15.2s → 10.5s`(`hpFloorTime`), 링 축소 시작 `16 → 10.5s`, 축소 속도 `0.08 → 0.15/s`, `ringMin 0.9 → 0.8`, 하드 타임아웃 `50 → 26s`.
- 대미지: `damageScale 1.85` — 돌진 헤비 `5.6+3.8p → ×1.85`(≈10.4~17.4), 일반 `2.2+1.6p → ×1.85`, 동시 돌진 `6.4 → 11.8`, 스모 밀치기 범프 `0.4+0.7s → ×1.4`. **히트스톱(헤비 0.075~0.095s·일반 0.038s)·카메라 셰이크·링·파티클·클레이 칩 연출은 그대로** 두어 손맛은 유지.
- 실측(60fps 고정 스텝 20판, 펫 1 feature 기준): **전투 시간 평균 11.5s(10.5~13.1)**, Battle 탭부터 승자 필까지 **전체 평균 15.6s(14.4~17.4)** — 이전 v8.3은 같은 조건 전투 15.4~18.8s / 전체 20.1~23.1s. 20판 승패 10승 10패.
- 프리뷰 검증 스텝 2판: 데스크톱 전체 **15.97s**(전투 11.78s, `Seed wins!`), 모바일 **15.85s**(전투 11.58s, `Seed wins!`).

### v8.4 검증 (프리뷰 URL, 데스크톱 1280×800 + 모바일 390×844)
- `npm run build` 성공. 프리뷰 **HTTP 200**, 콘솔 에러 0 · pageerror 0 · 4xx/5xx 0. `versionTag: "8.4"`, `.glb` 3종 ready, 오프닝 3종 → Pebble 입장.
- 회귀: 하단 라벨 `Evolve · Scan · Battle` (모바일 캡슐 안쪽 9/6/9px), 3종 도트 `Pebble·Blocky·Seed`, 모바일 가로 오버플로 0, 스캔 가이드 `1/3 · Front` · `Tap Photo to pick one, or try Demo`, Demo 배지 `Demo sample · 3-view`, 홈 복귀 fov 정상(데스크톱 36, 모바일 44). `src/tapcut.js`·`src/camera.js`·`src/cutout.js`는 **변경 없음**.
- 산출물: `downloads/nameless-pet-demo-v8.4/` — 29장 (데스크톱 `01`·`10`~`13`, 모바일 `20`~`25`) + `verify-report.json`.

### 정직한 한계 (v8.4)
- **배틀 템포 수치는 60fps 리듬 기준**: 이 헤드리스 검증 환경은 소프트웨어 렌더(SwiftShader)라 실제 rAF가 데스크톱 ~4fps·모바일 ~8fps이고, 엔진이 프레임 `dt`를 50ms로 캡해 게임 시간이 벽시계보다 약 0.4~0.5배 느리게 흐른다. 그래서 같은 빌드도 실제 벽시계로는 모바일 헤드리스 1판 **28.5s**(전투 게임시간 11.67s)이 걸렸다 — v8.3이 매쉬에게 "약 40초"로 보인 것과 같은 원인이다(당시 게임 시간 15.4~18.8s). 실기기 60fps에서는 위 60fps 스텝 실측값(전체 평균 15.6s)이 실제 체감 시간이다. 저fps 자동화 환경에서도 25초 안쪽 벽시계를 원하면 게임 시간을 ~10초로 더 줄여야 한다.
- 진화 부착물 상한은 회전된 홀더의 월드 AABB를 기준으로 계산해, 최종 부착물의 실제 최대 변은 상한보다 약간 작게 나온다(Blocky 머리 0.287 vs 상한 0.334). 수치는 몸통 로컬 AABB(정점 샘플링) 실측이다.
- 픽셀 스프라이트 Z는 절차적 폴백 얼굴용으로만 남아 있고(그리드만 개선), `.glb` 경로에서는 이번 검증에서 실행되지 않았다(폴백 미검증). `spark`·`note` 픽셀 심볼은 v8.3 그대로다.
- 수면 연출의 `Z z`는 `GlbFace` 아트(짙은 타우프 잉크) 그대로이며, 무광 클레이 질감의 도형이 아니라 손그림 글리프다.
- 배틀 승률은 상대가 무작위(종·feature 1~2개·power 보너스)라 판마다 흔들린다(20판 10승 10패). 플레이어가 고른 펫의 종·feature 수에 따라 달라진다.
- 실기기 카메라 라이브 프레임·터치 탭 누끼·4단계 로딩 카드 경로는 이번 회차에 코드 변경이 없어 재검증하지 않았다(v8.3 검증 그대로).

---

## (이전) v8.3 — 교차검수 P0 7건 + 공통 UI 3건 수정


무광 클레이 생명체가 사진으로 가져온 물건을 삼키며 진화하는 3D 토이. **펫은 말을 못 하지만(대사 없음) 게임 UI·안내·라벨은 쉬운 영어로 친절하게** 안내한다.
**브랜치:** `chips/v8.3` (`chips/v8.2` `094b009`에서 분기 — `main` `cf2d4cb` · `chips/v7.1` `676ef90` · `andrew/v7.1` `d879087` · `mash/v7.1` `711cf76` · `chips/v8-glb` `8ed8e31` · `chips/v8.1` `2a0dea8` · `chips/v8.2` `094b009` 는 그대로)
**커밋:** `4dda6d8` (P0 7건 + 공통 UI 3건 구현) → README
**프리뷰 URL:** https://nameless-pet-demo-git-chips-v83-billyxbilly.vercel.app/ (브랜치 `chips/v8.3` → Vercel 슬러그 `chips-v83`)
**이전(v8.2):** https://nameless-pet-demo-git-chips-v82-billyxbilly.vercel.app/
**라이브(v7):** https://nameless-pet-demo.vercel.app/ (서버비 0원 · 전부 온디바이스)

## v8.3에서 바뀐 것 — 앤드류(ChatGPT) P0 3건 + 매쉬(Muse) P0 4건 + 공통 UI 3건

### 앤드류 P0
1. **진화 자원 손실 버그 (`requestEvolve` / `startAbsorbFx`, `src/app.js`)** — 원인: `Evolve`가 바닥의 **모든** 비소비 물건을 `absorbed=true`로 바꾸고 흡수 연출에 넣었는데, 유전자는 `specs` 배열의 **마지막 항목(가장 최근 물건)** 하나만 feature로 썼다. 그래서 관찰된 병 + 미관찰 머그가 있으면 둘 다 사라지고 feature는 머그로 붙었다. 수정: 이번 진화의 대상은 **관찰된(observed) 물건 중 가장 최근 것 1개**뿐. 그 1개만 `absorbed`/흡수 연출/`consumed`되고 feature도 그 물건 색·라벨로 1개 붙는다. 미관찰 물건은 바닥에 그대로 남고, 관찰된 다른 물건은 다음 `Evolve` 차례를 기다린다.
   - 검증(프리뷰): 관찰 병 + 미관찰 머그 → `Evolve` → 병만 consumed, 머그 `observed=false absorbed=false consumed=false`, stage 0→1, feature `["side","bottle","#8ba7cd"]`. 미관찰 머그만 남은 상태에서 `Evolve` → 아무것도 소비 안 됨(고개 갸웃 `curious`). 머그를 관찰 처리 후 `Evolve` → 머그만 feature 2로 추가(`["head","mug"]`). 둘 다 관찰된 상태에서 `Evolve` 1회 → **가장 최근 관찰 1개(머그)만** consumed, 나머지 병은 `observed=true`로 남아 다음 진화 재료.
2. **촬영 가이드 라벨을 실제 축에 맞춤 (`_updateGuide`, `src/camera.js`)** — 실제 캡처 축 `AXES = ['front','side','back']`에 맞춰 **`1/3 · Front` → `2/3 · Side (90°)` → `3/3 · Back`**, 3번째 팁은 `Last one — turn it to the back`. `Top or back` 문구 제거.
3. **Demo 합성 3뷰 배지 분리 (`makeDemoSpec`, `src/objects.js` + `showScanBadge`, `src/app.js`)** — Demo 토이는 `aiCutout:false, cutoutMode:'demo'`로 두고 배지를 **`Demo sample · 3-view`**(2장이면 `· 2-view`, 호박색)로 표시. 실제 AI 누끼 배지는 `3-photo 3D · AI cutout · coffee mug`(초록)로만 나온다.

### 매쉬 P0
4. **하단 `Evolve / Scan / Battle` 라벨 잘림 (`src/style.css`)** — 캡슐(`.dock::before`)이 고정 높이 74/70px라 라벨이 1~3px 밑으로 잘리고 가운데 `Scan`이 3px 적게 들어갔다. 캡슐을 `top:2px; bottom:0; height:auto`로 바꿔 내용 높이에 맞추고 독 패딩 `12px 0 8px`, 라벨 `line-height:1.15`. 실측: 데스크톱 라벨이 캡슐 바닥에서 6~8px, 아이콘이 위에서 4~10px 안쪽(잘림 0), 모바일 6~9px / 5~10px 안쪽.
5. **노란 `Grain` 제거, 3종 고정 (`src/bodies.js` `FRIEND_KINDS=[0,1,3]`)** — 상단 좌측 전환 메뉴에서 Grain 도트 삭제( Pebble · Blocky · Seed 3개), `New` 세대교체 순환과 배틀 상대(`randomGenome`)도 3종만 돌도록 묶었다. 오프닝(`OPENING_KINDS`)도 같은 상수 공유.
6. **상태 아이콘 tofu 깨짐 해소 (`src/app.js`)** — 사용자에게 보이는 글리프 중 라틴 폰트에 없는 것(체크 `✓`)이 원인이었다. 배지 문구에서 `✓` 제거(상태는 색 점이 표시: 초록=AI 컷아웃 성공, 호박=오프라인/Demo), `AI ✓ label` → `AI cutout · label`. 종이 타원 `…`도 `...`로 바꿔 UI 텍스트는 `·`/`°`/`—` 외에는 ASCII만 남겼다. 헤드리스에서 보이는 모든 텍스트 노드(데스크톱 127개·모바일 65개)를 캔버스로 그려 notdef(tofu) 글리프와 비교 → **깨진 글자 0**.
7. **배틀 이름표 + 승자 표시 (`index.html`, `src/app.js`, `src/style.css`)** — HP바 위에 **`Pebble (You)`**(왼쪽·호박) / **`Blocky (Foe)`**(오른쪽·파랑) 이름표, 체력바가 0이 된 쪽 이름은 흐려진다. 결과 상태에서는 HP바 아래 필로 **`Pebble wins!`**(같은 종끼리 만나면 `Your Pebble wins!` / `Foe Pebble wins!`) 가 떠오른다.

### 공통 UI
8. **모바일 홈 펫 크기 (`makeHomeCam`, `shelterScale`, `src/structures.js`)** — 390×844에서 홈 카메라를 정면 `(0.40, 2.25, 8.7)` → 앞-왼쪽 `(-2.06, 1.65, 8.04)`(target `(0.36, 0.39, 0.06)`)로 당기고, 세로 화면에서만 쉼터를 86% 스케일로 그린다(쉼터 `rest` 위치도 스케일 반영). 펫 화면 폭 131px→약 141~152px(+8~16%), 펫 최소 x≈21px·쉼터 오른쪽 끝 361px(390 중, 여백 28px) — 3종 모두 잘림 없음. 데스크톱 카메라·스케일은 그대로.
9. **배틀 링 좌우 여백 (`makeBattleCam`)** — 모바일 배틀 카메라 `(0, 4.05, 9.8)` → `(0, 4.40, 10.72)` (fov 56 유지). 링 좌우 여백 1.9%/2.3% → **6.5%/6.5%**, 플랫폼 5%/5%. 데스크톱은 19.5%/20.3%로 그대로.
10. **진화 후 AI 배지 ↔ `Before` 겹침 (`src/style.css`)** — 좁은 화면(≤640px)에서 우상단 코너가 2행(`Before`·`New` = y 52~88)으로 접히므로 상태 배지를 `top: 48px` → **`98px`** 로 내렸다. 실측: 모바일에서 `Before`(217~302px) · `New`(306~378px)와 배지(y 98~128) **겹침 없음**(overlap false), 데스크톱도 겹침 없음.

### v8.3 검증 (프리뷰 URL, 데스크톱 1280×800 + 모바일 390×844)
- `npm run build` 성공. 프리뷰 **HTTP 200**, 콘솔 에러 0 · pageerror 0 · 4xx/5xx 0. `versionTag: "8.3"`, `.glb` 3종 ready.
- v8.2 회귀 없음: 탭 칩 `Selected! Cutting out...`(opacity 1), 로딩 카드 `1/4 Loading AI...`(스피너·Cancel·힌트·경과초 2.9s), 미리보기 `Tap again to change`(`ai-component` · `coffee mug`), `Use`→`2/3 · Side (90°)`→`3/3 · Back`, 3장째 Use→`hull3` 3뷰 오브젝트 소환·배지 `3-photo 3D · AI cutout · coffee mug`.
- 3종 전환(도트 클릭 → Blocky/Seed/Pebble `kindId`·active 도트 일치), 오프닝 3종 `[0,1,3]`.
- 배틀: 데스크톱 `Seed wins!`(결과 `lose`), 모바일 `Blocky wins!`(같은 종끼리는 `Your Pebble wins!`) — 이름표·승자 필 위치가 HP바/링과 겹치지 않음. Home 복귀 fov 36.
- 산출물: `downloads/nameless-pet-demo-v8.3/` — 25장 (`00`~`14` 데스크톱, `20`~`28` 모바일) + `verify-report.json`(`verify-report-desktop.json`·`verify-report-mobile.json`).

### 정직한 한계 (v8.3)
- **모바일 카메라 각도가 바뀌었다**: 펫을 렌즈에 더 가깝게 두려고 홈 카메라를 정면에서 살짝 앞-왼쪽(약 14° 옆) 시점으로 옮겼다. 390×844 기준이며 가로/태블릿(≥0.8 aspect)은 v8.2 그대로다. 세로에서도 쉼터가 86%로 조금 작게 보인다.
- 펫은 홈 주변을 자유롭게 돌아다니므로(반경 최대 ~1.8) 화면 끝까지 걸어가면 가장자리에 닿을 수 있다 — 프레이밍은 홈 자세 기준.
- `✓` tofu는 매쉬의 환경에서 관찰된 것이라 여기서는 재현되지 않았고(이 환경에선 `✓`가 정상 렌더), 폰트 의존 글리프를 아예 빼는 방식으로 대응했다. `·`/`°`/`—`는 유지(표준 라틴 폰트에 있음).
- 배틀 이름표는 영어 종 이름(Pebble/Blocky/Seed)에 `(You)`/`(Foe)`를 붙인다. 같은 종끼리 싸우면 `Your … wins!`/`Foe … wins!`로 구분한다.
- 실기기 카메라 라이브 프레임·터치 롱프레스 경로는 여전히 헤드리스에서 검증하지 못했다(업로드 경로로 검증).
- `chips/v8.2` 로컬 저장분에 `Grain`(kind 2)이 저장돼 있으면 전환 메뉴에 그 도트가 없다(새로 선택 화면을 거치면 3종 중 하나로 시작).

---

## (이전) v8.2 — 탭 누끼 선택 · 단계별 로딩 카드 · 프리뷰

## v8.2에서 바뀐 것 (우영님 요청: "손가락으로 누르면 해당 물체를 딸 수 있게" + "시간이 오래 걸리면 로딩 표시")

### 1) 손가락 탭 = 누끼 선택 (스캔 화면)
- 사진 촬영/업로드(또는 2~3장 동시 선택) → 프레임이 얼어붙고 **`Tap the object to cut out`** 안내가 뜬다. 화면을 손가락으로 **탭**하면:
  - 탭 좌표에 **파스텔 앰버/크림 반투명 선택 링 + 퍼지는 펄스 2겹 + 중심 점**이 찍히고(`src/camera.js` `_drawTapRing`, rAF 애니메이션),
  - 탭 지점 위에 **`Selected! Cutting out...`** 칩이 뜬다(약 0.76초 링 비트 뒤 로딩 카드로 전환).
  - 탭 스테이지 버튼은 `Photo`(다른 사진) · `Retake`(뷰파인더로).
- **탭 좌표가 실제 누끼에 반영되는 방식 (`src/tapcut.js` `cutoutAtTap`)** — 장식이 아니라 전경 시드:
  1. 온디바이스 AI 매트(ORMbg, Apache-2.0)를 연결 성분으로 라벨링 → **탭 픽셀이 속한 성분**(또는 손가락 반경 4.5% 이내의 가장 가까운 성분)을 선택. 따로 떨어진 두 물체는 탭한 쪽만 따진다.
     - 실제 사진 `mug.jpeg`(흰 머그 2개) 에서 왼쪽 탭 → 왼쪽 머그(10827px, 마스크 좌/우 픽셀비 0.41), 오른쪽 탭 → 오른쪽 머그(11279px, 2.11).
  2. 매트가 유리·물·반사 때문에 조각조각 끊기면, 선택 성분에서 9px(420px 크롭 기준 2.2%) 이내로 닿은 조각들을 자동 병합(`ai-component+near`).
  3. 같은 매트 한 덩어리로 붙어 있는 두 색 물체는 **보수적 컬러 분할**: 탭 주변 색의 평균·편차로 허용오차를 정하고, 그 색 영역이 덩어리의 20~85%이면서 빠진 부분의 색거리(L1)가 200 이상일 때만 분할(`ai-split`). 안쪽에 생긴 작은 구멍(라벨·하이라이트, 성분 면적의 10% 이하)은 메운다 — 머그 손잡이 구멍(18~22%)은 그대로 둔다.
  4. 탭이 매트 위에 없거나 AI가 오프라인이면 **탭 색에서 직접 색 영역 성장**(`tap-color` / `tap-color-only`, 허용오차 = 54 + 2.6×국소 색편차). AI 오프라인에서도 탭한 위치 따라서 결과가 달라진다.
  5. 마지막 수단: 탭 중심 반경 30% 창으로 v8.1 색 누끼(`tap-window`).
- **미리보기 확인 단계**: 누끼가 끝나면 어두운 카드 위에 **탭한 물체만 오려낸 미리보기**가 뜨고(글로우 원 + 그림자), 안내는 `Tap again to change`, 버튼은 **`Tap again`** / **`Use`**. 화면을 다시 탭해도 다시 고를 수 있다. `Use` → 다음 단계(`2/3 · Turn side (90°)` → `3/3 · Top or back`) 또는 3장이면 자동으로 3D 빌드.
- **탭 물체만 이름 붙이기 (`classifyTapObject`)**: MobileNetV2 분류를 전체 프레임이 아니라 탭해 고른 실루엣의 꼭 찬 크롭에만 돌린다 — 머그 옆의 물병이 "coffee mug"로 불리던 오분류를 막기 위함(예: 실제 물병 사진 → `water bottle`, 합성 물병 → `screen` 같은 오분류는 남음).
- 2~3장을 한 번에 고르면 큐에 쌓여 **사진마다 탭 → 미리보기 → Use**가 이어지고, 마지막 사진을 Use하면 3D 빌드로 넘어간다.

### 2) 단계별 로딩 카드 (멈춘 건지 진행 중인지 확실히 보이게)
- 누끼 처리 중과 3D 빌드 중에 **반투명 클레이 카드**가 뜬다(`#scan-loading`):
  - 회전 스피너 + **단계 점 `1/4`~`4/4`** + 단계 문구 **`Loading AI...` → `Finding the object...` → `Cutting it out...` → `Building 3D shape...`**
  - 진행 바(모델 다운로드 %가 잡히면 실제 %, 그 외엔 흐르는 인디티미닛 바)
  - **경과 초 라이브 표시**(`0.0s` → 100ms마다 갱신, `tabular-nums`), 1.2초 넘으면 `First time takes ~10–20s` 안내
  - **`Cancel` 버튼**: 진행을 중단하고 바로 이전 화면(탭 화면)으로 복귀. 다음 탭은 즉시 새 작업으로 진행된다.
- **AI가 돌 때 화면이 멈추지 않게**: ONNX Runtime WASM을 **워커 스레드**에서 실행(`env.backends.onnx.wasm.proxy = true`, `src/cutout.js`). 단계 전환마다 `requestAnimationFrame + setTimeout`으로 프레임을 양보하고, `analyzeWithAI`의 긴 await는 취소 가능(`abortable`)하게 바꿨다.
  - 헤드리스 실측(프리뷰, 1280×800): 프록시 전에는 첫 로딩 중 메인 스레드가 **7.84초** 멈춰 스피너·초 카운터가 얼었고, 프록시 후 로딩 중 100ms 틱 **95회** · 최대 간격 **1.76초** · 서로 다른 경과 초 표시 **92개**(0.0s, 0.1s, 0.2s …). 모바일 390×844: 틱 21회 · 최대 간격 0.60초.
- 3D 빌드(4/4)는 `Use`/`Done` 뒤 실제 복원·소환을 하며, 카드가 최소 0.42초는 보이도록 했다.

### 3) v8.1 기능 유지
- 밝은 파스텔 클레이 `.glb` 3종, 오프닝 2단계 선택 카드(`Pick a friend` → `Pick`), SoftBody 정점 셰이더, 갭모에 표정 글리프, 배틀 줌아웃(fov 38/56), 캔버스 재도색 가드, 쉬운 영어 UI를 그대로 유지.
- v8.1 촬영 가이드 `1/3 · Front` → `2/3 · Turn side (90°)` → `3/3 · Top or back`와 고스트 실루엣도 유지.

### 4) v8.2 검증 (프리뷰 URL, 2027-01-01~02)
- `npm run build` 성공. 프리뷰 https://nameless-pet-demo-git-chips-v82-billyxbilly.vercel.app/ **HTTP 200**, 콘솔 에러 0 / pageerror 0 / 4xx·5xx 0 (데스크톱 1280×800 + 모바일 390×844).
- 탭 UI: 업로드 직후 `stage tap · 1/3 · Front · Tap the object to cut out`, 버튼 `Photo`/`Retake`. 탭 직후 칩 `Selected! Cutting out...`(opacity 1, tap 262,400 → 링 중심 405,500).
- 로딩 카드: `1/4 Loading AI...` · 스피너 보임 · Cancel 보임 · 1.8s에서 힌트 표시, 단계 제목 변이 로그 `Loading AI... @1/4 → Finding the object... @2/4 → Cutting it out... @3/4`, 3장째 Use 뒤 `4/4 Building 3D shape...`(pips done/done/done/active).
- 탭이 결과를 바꿈: 합성 2물체 사진에서 머그 탭 → `ai-component` · `coffee mug` · 대표색 `#b33528…` 9339px / 물병 탭 → `ai-component` · 대표색 `#2f65b0…` 6015px. 실제 머그 2개 사진 왼쪽/오른쪽 탭 → 마스크 좌우 픽셀비 0.411 vs 2.106(거울상).
- 흐름: Use → `2/3 · Turn side (90°)` → Use → `3/3 · Top or back` → Use → 3D 빌드(`hull3`, 3뷰) → 오브젝트 소환 확인. Cancel → `stage tap`, busy false, 로딩 비활성, 링/탭 초기화. Retake → 뷰파인더.
- 회귀: 오프닝 카드 `Pebble / Calm & round`, 독 라벨 `Evolve/Scan/Battle`, 분노 SoftBody `wave 0.0286`, 배틀 카메라 (0.04,3,6.82) fov 38 → Home 복귀 fov 36.
- AI 오프라인(CDN 차단) 로컬 검증: 합성 머그/물병 탭 → `tap-color-only` 로 각각 빨강/파랑 영역만 분리(붉은 머그 6236px vs 파란 물병 4667px).
- 산출물: `downloads/nameless-pet-demo-v8.2/` — `01-scan-tap-guide.png`, `02-scan-tapped-ring.png`, `03-scan-loading-progress.png`, `04-scan-cutout-result.png`, `04b-scan-cutout-result-bottle.png`, `04c/04d-scan-cutout-real-mug-left/right.png`, `05-mobile-scan-loading.png`, `05b-mobile-cutout-result.png`, `06-regression-battle-zoomout.png`, `07a-mobile-scan-tap-guide.png`, `00-opening-3glb.png`, `raw/`(미리보기·마스크 PNG), `verify-report.json`.

### 5) 정직한 한계 (탭 누끼)
- **SAM급 클릭 분할이 아니다.** 0원·온디바이스 웹 빌드에 400MB급 클릭 분할 모델을 넣지 않았다. ORMbg는 클릭·박스 프롬프트를 받지 않으므로 "탭 → 그 위치의 매트 성분/색 영역 선택" 방식이다.
- 매트가 한 덩어리로 **서로 붙어 있는 같은 색 물체**(예: 흰 컵 두 개가 맞닿음)는 컬러 분할 조건(20~85%, 색거리 200)을 못 넘으면 한 덩어리로 남는다.
- 반투명 유리·물처럼 매트가 **조각조각 끊기는 물체**(실제 `bottle.jpeg` 물병, 성분 55개)는 탭 성분 + 9px 이내 이웃 조각 병합으로도 일부만 남는다(병 하단 조각 3001px). 불투명 장난감·머그·사과 같은 일반 물체는 깔끔했다.
- AI 오프라인 `tap-color`는 탭 주변 색과 비슷한 부분만 따므로 그늘진 손잡이·다른 색 뚜껑·라벨은 빠질 수 있다(흰 머그 2개 사진의 오른쪽 머그는 배경과 색이 비슷해 색 성장이 실패 → 탭 중심 창 색 누끼로 폴백).
- 분류(MobileNetV2)는 합성 그림처럼 학습 분포 밖 이미지에서 라벨이 틀릴 수 있다(예: 합성 물병 → `screen`, 사과 → `orange`).
- 첫 AI 로딩은 여전히 ~10초(모델 44MB 다운로드 + WASM 초기화), 이후 탭마다 ~8~9초(헤드리스 swiftshader CPU 기준). 프록시 워커 때문에 체감 UI는 끊기지 않지만 대기는 길다.
- 카메라 실기기(live 프레임 촬영 → 탭)는 헤드리스에 카메라가 없어 단위 검증하지 못했다 — 업로드/멀티업로드 경로로 검증.

---

# 이전 기록 — v8.1 (밝은 파스텔 클레이 · 말랑 모션 · 가이드 UI · 프리뷰)

## v8.1에서 바뀐 것

### 1) 칙칙한 색감 → 밝고 뽀송한 파스텔 클레이 (가장 체감 큰 항목)
**원인(측정):** TRELLIS.2 Turbo가 구운 어두운 음영이 baseColor에 그대로 남아 있었고(파란 넙적이 V 0.455), `metallicRoughness` 맵의 금속 채널이 파란 넙적이 평균 **0.45**(최대 0.96)·초록 0.01·크림 0.01로 섞여 있어 파란 넙적이가 회색 금속처럼 어두워졌다. 크림 씨앗은 roughness가 0.43(젖은 광택)이었고, v8은 `material.roughness`/`metalness`를 덮지 않아 맵 값을 그대로 썼다. 게다가 텍스처 알파에 구멍(초록 48%가 alpha 0)이 있어 밉맵 가장자리에 검은 기운이 섞였다.
**텍스처 재가공(`work/glb-v81/rebuild_glbs.py`, 원본 `work/glb-v81/src_orig/*.glb`에서 결정론적으로 재생성):**
- UV 래스터 커버리지 마스크 계산 → 저주파(σ≈46px) 구운 음영을 34~50%만 남기고 평탄화, 고주파 클레이 결은 0.46~0.70 지수로 보존, V(명도)를 목표 파스텔로 상향
- 몸통 색상(hue 가중 ±24°)만 v4 시안 색상으로 회전(파랑 +16° · 초록 −10° · 크림 −12°), 채도는 파스텔 배수(0.68·0.62·0.76)로 정돈, 눈(어두운 픽셀)은 보호
- 거터(비어 있는 UV 외 영역)를 가장자리 색으로 번짐 채움 → 밉맵 검은 테두리 제거. 알파 제거(RGB WebP)
- `metallicRoughness`를 무광 클레이로 교체: 금속 B=0, roughness G=0.905/0.91/0.90(약간의 원본 요철만 18% 보존), R=255 → WebP 2~8KB
- GLB 재포장: 재질에 `metallicFactor 0.0`, `roughnessFactor 1.0` 명시 + `name clay`. 지오메트리·확장(`EXT_texture_webp`, `KHR_mesh_quantization`)은 그대로
- 런타임(`glbmodels.js`): baseColor `SRGBColorSpace` 강제, `metalness=0`, `roughness=1.0 × 맵`, `envMapIntensity 1.7→1.15`
- 조명(`app.js`,`clay.js`): hemi 0.30→0.40, sun 0.84→0.92, fill 0.12→0.32, backRim 0.10→0.18, `environmentIntensity` 0.42→0.52 (프론트면이 어둡지 않게)

| 캐릭터 | v8 화면 중앙값 RGB (H/S/V) | v8.1 화면 중앙값 RGB (H/S/V) | v4 클레이 시안 목표 |
|---|---|---|---|
| 파란 넙적이 | (85,109,109) H180 S.22 **V.427** | **(141,157,163) H196 S.135 V.639** | (140,155,158) H197 S.11 V.62 |
| 초록 각돌 | (136,156,130) H106 S.167 V.612 | **(161,172,151) H91 S.122 V.675** | (160,170,149) H89 S.12 V.67 |
| 크림 씨앗 | (160,153,134) H44 S.162 V.627 | **(199,188,172) H36 S.136 V.780** | (204,194,181) H34 S.11 V.80 |

(오프닝 3마리 스크린샷 `01`에서 몸통 픽셀만 마스크해 측정. v8.1 세 종 모두 시안 목표와 RGB ±5 이내.)

### 2) 파란 넙적이 왼쪽 눈 옆 검은 점 제거
- 텍스처 공간에서 두 UV 아일랜드에 중복 도색된 잉여 점 2블롭 `(35.4, 656.1)`·`(65.9, 930.9)`을 찾아(3D 좌표 −0.212, 0.926 — 왼쪽 눈 −0.335와 오른쪽 눈 +0.341 사이의 안쪽 점) 확산 인페인팅(디스크 r19.5 + 헤일로, **3,154 텍셀**, 80회 디퓨전)으로 주변 파란 클레이로 덮었다.
- 결과(새 GLB 텍스처 재측정): 머리 영역 둥근 검은 점 = 4블롭 = **눈 2개 × 바깥/안쪽 UV 사본 2개**, 위치 x=+0.341 / −0.335 로 좌우 대칭. 안쪽 −0.212 점은 사라짐 → 정면에서 깔끔하게 두 눈만 남는다.

### 3) 말랑한 몸 움직임 (정적 통메시 보완)
- `glbmodels.js`에 `SoftBody` + 정점 셰이더(`onBeforeCompile`): 정점별 높이 속성 `aSoft`(0=바닥 고정, 1=꼭대기)로 **위쪽이 더 많이 휘는** 굽힘(fwd/side)·스쿼시 시 윗몸이 옆으로 퍼지는 puff·몸을 타고 올라가는 클레이 리플(사인파)을 적용. 모델별 로컬 정면/옆 축(`SOFT_AXES`)을 넘겨 yaw와 무관하게 같은 방향으로 휜다.
- 스프링 구동: 상체가 가속도 반대쪽으로 늦게 따라붙고(언더댐핑 k78~148·c8.5~11), 평소엔 wave 0.0045(잔잔한 호흡), 점프·착지·터치·분노·기쁨에서 최대 0.037까지 요동. 배틀 분노는 38/31Hz 잔떨림 추가.
- 연결: `pet.js`(laX/laZ/aVy·squash·표정), `opening.js`(미리보기·확인 기쁨), `battle.js`(돌진 가속·분노).
- 검증: 분노 표정에서 `uSoftBend`가 [0.03, −0.05, 0.04]로 진동, wave 0.036 (콘솔 에러 0).

### 4) 진화 부착물 톤 통일
- `genome.js` `pastelize()`: 물체 대표색을 따뜻한 크림 클레이(#E7DCC8) 쪽으로 38% 섞고 채도 ≤0.22·명도 상한 0.79~0.84로 클램프 → 보라 뚜껑·새빨간 패드 같은 튀는 색이 파스텔로 가라앉음.
- 흰 고리(컵 림·메달리온·뚜껑 손잡이)는 순백(#EDE4D5) 대신 크림(#E7DCC8)을 물체색과 40% 섞고, 두께/반지름을 줄임(파랑 컵 림 W×0.16→0.145·tube 0.255→0.235, 초록 뚜껑 W×0.33→0.265, 크림 옆 캡 0.138→0.119, 파랑 옆 패드 0.34→0.30, 초록 롤 0.092→0.082 등).
- 모든 부착물 재질에 `roughness 0.95 · metalness 0 · envMapIntensity 0.9`를 명시해 `.glb` 몸통과 같은 무광 클레이 패밀리로 묶음.

### 5) 배틀 핏자국 완화 → 귀여운 클레이 파편·별·먼지
- 빨간 핏방울(`#A81C13`) → **맞은 펫의 클레이 색 파편**(`genome.color`, 지름 0.034·스케일 1.35·개수 16/6→8/3, KO 18→9, 착지 10→5). 바닥/판 얼룩은 빨간 혈흔 → **파스텔 크럼·작은 별 스프링클**(#EFE0C8/#E7D3B6, 별 #FFE38F, 불투명도 0.9→0.62, 크기 0.42→0.26)로 교체, 개수도 축소.
- 몸의 멍/긁힘 → **연분홍 클레이 얼룩**(#E2AC9F/#CE9386, opacity 0.88)로 작게(0.07→0.05), 등장 확률 0.85/0.35.
- 타격 버스트 색에 있던 `#a01d14` 제거 → `#fff1c8/#ffd28a/#FFE38F/#FFFFFF` 별·스파클 + 클레이 먼지 한 겹 추가. 히트 플래시도 크림슨 → 따뜻한 코랄(#ff9a70, 강도 0.9→0.7).

### 6) 표정 — 평소는 순하고, 화나거나 기쁠 땐 과장(갭모에)
- `glbface.js`를 256px 만화풍 캔버스 아트 레이어 시스템으로 재작성: **겹겹이 살아 있는** 붉은 핏줄(외곽선+하이라이트)·번개(노란 채움+흰 코어)·불꽃(그라데이션+심지)·김(구름 3겹)·네 갈래 큰 별(광채+외곽선+광택 점)·작은 별·하트(광택)·`?`·땀방울·`z z`·KO(✕+소용돌이).
- **평소(calm)**: 글리프 없음. 잔잔한 호흡만. **호기심/삐짐/졸림**은 작은 글리프 1개.
- **화남(angry)**: 5겹(핏줄 + 번개 + 김 + 불꽃 + 김)으로 커지고 16Hz 떨림·맥동·회전, `pet.js` 몸통도 47/39Hz 강한 떨림·찌그러짐·기울임(rageShake) 추가.
- **기쁨(happy)**: 5겹(큰 별 + 작은 별 2 + 하트 + 작은 별)이 0.07~0.24s 시차로 톡톡 튀어나오며 리듬감 있게 바운스·회전, `pet.js` 몸통은 공중 바운스(7.4Hz, 0.115)와 좌우 스웨이(9.3Hz, 0.085) 추가. 오프닝 선택·진화·배틀 승리에서 연속 점프.
- `Symbols` 픽셀 ✦가 오프닝 라인업 위에 남던 문제 수정(오프닝 중 `greetWave` 차단), 글리프 캔버스가 2D 캔버스 백스토어 회수로 비던 문제는 공용 캔버스 가드(`registerCanvasRedraw`)로 재도색.

### 7) UI·가이드 — 쉬운 영어, 부드러운 반투명 클레이 톤 (v8.1 지시 반영)
- **컨셉 정정:** 무언어 UI가 아니라 **펫만 말을 못 하는 것**. UI/라벨/안내는 간결하고 쉬운 영어.
- **오프닝 2단계 선택**: 상단 `Pick a friend` / `Tap a friend to see it up close`, 하단 `Drag to look around` → 친구 탭 시 부드럽게 확대·전진(1.16×, 나머지 0.86×) + 카메라가 그 친구로 기울고, 이름 카드 슬라이드 업(`Pebble — Calm & round`, `Blocky — Strong & boxy`, `Seed — Small & gentle`) + `Back` / `Pick` 버튼 → `Pick` 확인 후 크게 기뻐하고 ~0.95초 뒤 방으로 입장. 카드가 뜨면 상단 제목은 페이드아웃.
- **촬영 가이드**: 중앙 반투명 원형 프레임(점선 링 + 앰버 눈금 4개 + 소프트 스포트라이트) + 단계별 문구 `1/3 · Front` → `2/3 · Turn side (90°)` → `3/3 · Top or back`, 팁 줄(`Fit the toy inside the circle` / `Line it up with the ghost, or tap Done` / `Last one — top or back view` / `Tap Done to build your toy`), 하단 버튼 라벨 `Photo` · `Done` · `Demo`, 좌상단 `‹ Back` 필 버튼.
- **메인 UI 라벨**: 하단 독 `Evolve` · `Scan` · `Battle`, 상단 `Look` · `Sound` · `Talk` (+ 조건부 `Before` · `New`), 배틀 중 좌상단 `Home` 버튼(배틀 탈출 경로 추가). AI 상태 배지·촬영 AI 칩도 짧은 영어 문구를 실제로 표시(`AI cutout model 40%`, `AI ✓ mug`, `AI offline · color cutout`).
- **상황 힌트 필**(독 위): `Tap Scan to add a toy` → `Your buddy is looking at the toy…` → `Tap Evolve to grow!` → `All grown up! Try Battle`, 진화 중 `Growing…`.
- 스타일: 둥근 필/캡슐, 여유 있는 패딩, 12~16px 굵은 라운드 타이포, 반투명 블러, `cubic-bezier(.22,1,.36,1)` 페이드/슬라이드/스케일 전환. 모바일 390px에서 `overflowX 0`.

### 8) 전투 카메라 줌아웃
- 데스크톱 `(0, 3.15, 6.95) → target (0, 0.42, 0)`, fov 38 (v8: `(0,2.55,5.0)` fov 36) / 중간 비율 `(0,3.55,7.9)` fov 44 / 세로 모바일 `(0,4.05,9.8)` fov **56**(v8은 44)** — 링 전체(지름 5.0)와 두 펫 전신·그림자가 세로 화면에서도 한눈에 들어옴(측정: 모바일 가로 시야 ≈ 5.5 world). 배틀 종료/리사이즈 시 fov 원복, 모바일에서 HP바가 Home 버튼과 겹치지 않게 아래로 내림.

### 9) v8.1 검증 (프리뷰 URL, 2027-01-01)
- `npm run build` 성공. 프리뷰 https://nameless-pet-demo-git-chips-v81-billyxbilly.vercel.app/ **HTTP 200**, 콘솔 에러 0 / pageerror 0 / 4xx·5xx 0 (데스크톱 1280×800 + 모바일 390×844).
- 모델: `blue-pebble.glb` 669,584 B · `green-block.glb` 754,524 B · `cream-seed.glb` 752,064 B = **2.08 MB**(v8 2.32 MB, −10%) · 삼각형 23,304 / 24,240 / 24,484 그대로. 재질 `metallicFactor 0`, 런타임 기준 metalness 0 · roughness 0.906/0.942/0.89.
- 오프닝 가이드: 제목 `Pick a friend`, 탭 → `cardShown true`, 카드 `Blocky / Strong & boxy`, `preview 1, picked −1`(확인 전), `Back` → `preview −1, cardShown false`, `Pick` → `chosen true`, 입장 후 kind `blue_pebble`.
- 촬영 가이드: `1/3 · Front` / `2/3 · Turn side (90°)` / `3/3 · Top or back` 텍스트 전환 확인, 오버레이 `open true`.
- 배틀: 데스크톱 카메라 `(0.02, 3.11, 6.77)` fov 38 → 판 전체·두 펫 전신 프레임, 17.25초에 `result` 종료, 얼룩(파스텔) 46개, `Home` → `in-battle false`, fov 36 복귀. 모바일 fov 56, 카메라 `(0.02, 3.97, 9.75)`.
- 진화: 3종 모두 합성 물체 3개로 stage 3 부착물(앞/뒤) 렌더 확인, 실제 흡수→진화 흐름(stage 1, side:mug, 게이지 [2,0,0]) 로컬 확인.
- 산출물: `downloads/nameless-pet-demo-v8.1/` — `01-opening-3glb-bright.png`, `02-blue-pebble-dot-fixed.png`, `03-green-block-bright.png`(+`03b` 측면), `04-cream-seed-bright.png`(+`04b`), `05-battle-effects.png`(+`05b-2~4`), `06-opening-guide.png`(+`06b`), `07-battle-zoomout.png`(+`07b`), `08-home-ui-pebble.png`, `09-expr-happy-pebble.png`, `10-expr-angry-pebble.png`, `11*-evolved-*.png`, `12*-scan-step*.png`, `13-battle-result.png`, `14*-mobile-opening*.png`, `15-mobile-home.png`, `16-mobile-battle-zoomout.png`, `verify-report.json`.

### 10) 여전히 남은 아쉬운 점
- `.glb`는 여전히 정적 통메시 — **눈 깜빡임·눈동자 이동·입 모양 변화는 없다.** 표정은 머리 위 글리프 아트(겹겹이·과장)와 몸의 떨림/바운스/스쿼시로만 전달한다(내일 민무늬 `.glb` 추출 후 진짜 표정 파츠 예정).
- 텍스처는 1024px 1장·정점 23~24k 그대로. 파란 넙적이 구운 음영은 34% 남겨 두었고(형태 음영 유지 목적) 확대하면 TRELLIS 특유의 얼룩·저해상도 경계가 살짝 보인다. 초록 각돌 눈은 원본 텍스처 해상도 한계로 가장자리가 부드럽다.
- 진화 부착물은 여전히 코드 도형(원환·캡슐·상자)이라 `.glb` 조형 디테일보다 단순하고, 크림 씨앗의 옆 캡·뒤 메달리온은 시안의 비율과 미세하게 다르다.
- 얼룩·파편은 파스텔이라 `Battle`의 타격감이 v8보다 약해 보일 수 있다(의도된 완화). HP바·KO 연출은 숫자 없음 유지.
- 진짜 카메라·사진 2~3장 멀티뷰 업로드는 헤드리스 환경 제약으로 이번 회차에도 실기기 검증하지 않았다(가이드 문구·프레임은 가짜 shot으로 단계 전환만 확인).
- 배틀 카메라 줌아웃으로 모바일에서 펫이 화면 가로의 약 1/4 크기로 작아진다(판 전체를 보여주기 위한 trade-off).


## v8에서 바뀐 것 — `.glb` 3D 모델 적용

### 1) 모델 웹 최적화 (`public/models/*.glb`, `gltf-transform` 4.5.1)
| 캐릭터 | 원본 | 최종 | 삼각형 | 텍스처 | 정면 `yaw` | 정규화 스케일 |
|---|---|---|---|---|---|---|
| 파란 넙적이 `blue_pebble` | `downloads/glb-blue-pebble.glb` 9.93 MB · 291,304면 | `models/blue-pebble.glb` **690 KB** | **23,304** | 2048→1024 WebP 81.5 + 25.4 KB | `+90°` (원본은 머리가 −X) | ×1.511 (높이 0.62 · 폭 1.04 · 길이 1.51) |
| 초록 각돌 `green_block` | `downloads/glb-green-block.glb` 6.74 MB · 184,402면 | `models/green-block.glb` **850 KB** | **24,240** | 2048→1024 WebP 154.8 + 41.9 KB | `0°` (이미 +Z 정면) | ×2.221 (높이 1.02 · 폭 0.84 · 깊이 0.64) |
| 크림 씨앗 `cream_seed` | `downloads/glb-cream-seed.glb` 9.70 MB · 282,122면 | `models/cream-seed.glb` **781 KB** | **24,484** | 2048→1024 WebP 55.8 + 49.6 KB | `0°` (이미 +Z 정면) | ×1.046 (높이 1.05 · 폭 0.74 · 깊이 0.67) |
| 노란 마디 `yellow_grain` | (제공된 `.glb` 없음) | 절차적 클레이 몸체 유지 | – | – | – | – |

- 파이프라인(모델별 반복): `gltf-transform weld` → `simplify --ratio 0.07~0.11 --error 0.002` (씨앗은 `0.003`) → `resize --width 1024 --height 1024` → `webp --quality 82` → `quantize`(KHR_mesh_quantization, 정점 16-bit·노말 8-bit·UV 12-bit) → `inspect` 검증.
- 원본 26.4 MB → **2.32 MB** (−91%), 삼각형 758k → 72k (−90%). `EXT_texture_webp` + `KHR_mesh_quantization` 두 확장을 Three.js r170 `GLTFLoader`(게임)와 r160 뷰어에서 모두 로드 확인(디코더 파일 불필요, 드라코·메쉬옵트 미사용).
- 원본 vs 최종 같은 카메라 렌더 비교(뷰어): 평균 픽셀 차이 0.74~2.23/255, 8/255 초과 픽셀 2.2~7.4% (실루엣 가장자리 안티에일리어싱 중심) — 눈·지느러미·뚜껑·가방·보틀캡·발톱 실루엣 유지.

### 2) 게임 통합 (`src/glbmodels.js`, `src/glbface.js`, `src/genome.js`)
- **모델 교체:** `buildCreature(genome)`가 해당 종의 `.glb`가 준비돼 있으면 `buildGlbCreature()`로 분기 — 절차적 몸체·점눈·스텁 다리 메시는 만들지 않는다(눈 4개 문제 없음). `.glb` 인스턴스마다 재질만 복제해 히트 플래시·화남 글루가 개체별로 독립.
- **정면·접지·정규화:** 모델마다 `yaw` 회전 → 절차적 키와 같은 높이로 스케일 → x/z 중심을 몸통 중심에 맞춤 → `box.min.y`가 정확히 바닥(`-height/2`)에 닿도록 이동(`floorOffset === 0`). 피벗·스쿼시·기울임·그림자·배틀 돌진/히트스탑/넉백/텀블은 기존 `root → squashG → pivotG` 리그를 그대로 사용.
- **로딩/폴백:** 부팅 첫머리 `preloadGlbModels(7 s)`가 3종을 병렬로 받는 동안 글자 없는 세 알 펄스(`#glb-loader`)만 보이고, 첫 프레임이 그려지면 0.4 s 페이드아웃 → 절차적 메시가 잠깐 비치는 일 없음. 7 s 타임아웃·네트워크 실패 시에는 절차적 클레이 몸체로 폴백하고, 늦게 도착한 모델은 구독자(`onGlbUpdate`)가 펫·오프닝·유령을 그 모델로 교체.
- **표정 (정적 통메시):** 점눈 대신 `GlbFace` — 머리 위에 말 없는 픽토그램이 톡 튀어나온다: 화남=빨간 핏줄(맥동), 호기심=`?`, 삐짐=땀방울, 졸림=`z z`, 기쁨·평온=글리프 없이 기존 ✦/♪ 기호·점프·몸짓으로. 숨쉬기(y 스쿼시 0.011·수면 0.018), 탄성 점프(웅크림→도약→착지), 탭/쓰다듬기 반동, 시선을 향한 미세 고개 돌림(`pivotG.rotation.y`, ±0.16 rad) 추가.
- **진화 부착물:** `.glb` 실제 표면에 레이캐스트로 앵커(위=컵 림/뚜껑, 옆=패드/롤/캡, 뒤=메달리온)를 잡고, 부착물 크기는 `.glb` 실측 폭·깊이·높이 기준. 크림 씨앗은 이미 머리에 보틀캡을 쓰고 있어 컵 림만 0.62배로 줄임. 부착물 시간차 스프링 흔들림·국소 색 번짐·`c.surface`(배틀 상처 배치)도 레이캐스트 샘플러로 그대로 동작.
- **오프닝:** 3마리 `.glb`가 나란히 서서 숨쉬고 기울고 폴짝이며 탭하면 그 종으로 입장(기존 `OpeningScene` 로직 그대로, 모델만 `.glb`).
- **유지된 것:** 멀티뷰 Visual Hull 복원, 온디바이스 AI 누끼, 요철(범프)맵, 사진 UV·물건 물리, 배틀, 유령(진화 전 모습), `localStorage` 저장/복원(스키마 `version 7` 유지).

### 3) 정직한 한계
- 정적 통메시라 **깜빡임·눈동자 이동·입 모양 변화는 없다** — 표정은 머리 위 글리프 + 몸짓·기울임·스케일·입자·기존 기호로만 전달한다(웃음·눈웃음 같은 미세 표정 부재).
- 파란 넙적이: 원본 45° 단일 뷰 복원 탓에 정면에 점이 **3개**(왼쪽 눈 2개 뭉침 + 오른쪽 점 1개) 보이고, 지느러미·꼬리 곡면은 매끈하게 뭉개져 있다. 정면을 -X(머리)로 맞춰 정면에서 눈이 보이게 했다.
- 크림 씨앗: 얼굴은 −45°~0° 사이에 그려져 있고 등(+X)에 보틀캡이 있어 옆·뒤 부착물 앵커를 왼쪽·뒤쪽으로 비켰다.
- 초록 각돌: 옆(롤) 부착물이 팔·가방에 가려 잘 안 보인다.
- 노란 마디는 `.glb`가 없어 v7.1 절차적 클레이 그대로(스위처 4번째 점에서 확인 가능).
- 유령(진화 전 모습)은 반투명 재질 복제로 표시(기존과 동일).

### 4) v8 검증 (프리뷰 URL 기준, 2027-01-01)
- `npm run build` 성공. `chips/v8-glb` 커밋 `5ec412d` → Vercel 자동 프리뷰 https://nameless-pet-demo-git-chips-v8-glb-billyxbilly.vercel.app/ (HTTP 200, 콘솔 에러 0 / 4xx·5xx 0 / 실패 요청 0). `main`(`cf2d4cb`)·`chips/v7.1`(`676ef90`)·`andrew/v7.1`·`mash/v7.1` 그대로.
- 헤드리스(1280×800 · 390×844) 스모그: 오프닝 3 `.glb` → 가운데 탭 → 초록 각돌 입장·저장 → 새로고침 시 오프닝 생략·`.glb` 복원. 모델 실측: 파랑 23,304면 ×1.511 · 초록 24,240면 ×2.223 · 크림 24,484면 ×1.048 — 3종 모두 `minY 0`, 모델 내장 팔·다리만 쓰고(별도 limb 0) 점눈 메시 없음. 노랑 마디만 절차적.
- 첫 방문 로딩(프리뷰, 캐시 없음): 내비게이션→오프닝 표시 1.5 s, 로더 페이드아웃 완료 2.5 s. `.glb` 3종 전송량 522 + 641 + 557 KB(서버 압축) / 디코드 706 + 870 + 800 KB, 모델당 로드·파싱 1.04~1.08 s(헤드리스 SwiftShader).
- 실패 경로: `.glb` 요청을 차단하면 3종 모두 절차적 클레이로 폴백(오프닝·펫 정상, 페이지 에러 0).
- 실제 흡수→진화 후 부착물 3단계, 배틀(히트스탑·상처 배치·승패), 진화 전 모습(유령), 모바일 오프닝 3마리 한 화면. 산출물: `downloads/nameless-pet-demo-v8-glb/` (`01`~`15`, `verify-report.json`, `optimize-compare-report.json`).

## v7.1에서 바뀐 것 (이전 버전)

### 1) v7 아쉬운 점 4가지 수정
- **파란 넙적이 다리 밀착**: 다리를 몸통 아래(±0.31 / ±0.19)로 옮겨 지오메트리의 실제 밑면(`undersideAt`)을 재서 몸통 속에 0.09~0.11 world 단위로 박아 넣음(`plantedFoot`) → 구슬처럼 떠 보이던 다리가 일체형 클레이 조각으로 붙음.
- **크림 씨앗 비율**: 뾰족한 만두/복숭아 → 마스터 시트(`v7-exact-cream-seed-sheet.png`)처럼 통통한 쌀알 비율(높이:너비 1.29 : 1, 낮은 배 + 살짝 허리 + 둥근 왕관 + 2개의 발).
- **진화 부착물 도톰하게**: 몸통 실제 폭/깊이 기준으로 재설계 — 컵 림(파랑·크림, 두꺼운 3D 링 + 바닥), 초록 각돌은 뚜껑+손잡이, 옆 패드(파랑: 두꺼운 웨이브 손잡이 + 롤 로브), 초록 옆: 두툼한 말린 롤, 크림 옆: 굴곡 있는 두꺼운 캡 디스크, 뒤: 두꺼운 메달리온.
- **배틀 입 가림 수정**: 파란 넙적이 얼굴 방향을 위쪽 앞면(0, 0.30, 1)으로 올리고 얼굴 눈/입 위치를 살짝 위로 조정 → 위에서 내려다보는 배틀 카메라에서도 이 악문 입이 잘리지 않음.

### 2) 첫 3마리 말 없는 선택 오프닝 (`src/opening.js`)
- 저장된 선택이 없는 첫 접속에서 글자·버튼 없이 **파란 넙적이 · 초록 각돌 · 크림 쌀알** 3마리가 스튜디오 바닥에 나란히 서서 각자 숨 쉬고 깜빡이며 살짝 폴짝인다. (화면 UI는 숨김)
- 한 마리를 탭하면 깡충 뛰며 기뻐하고(초록: 행복 표정 + 링 + 빛 입자 + 클레이 먼지) 약 0.95초 뒤 그 개체로 방에 들어가 `localStorage`(`namelessPetV7.chosen = true`)에 저장.
- 다음부터는 오프닝을 건너뛰고 저장된 개체로 바로 시작. 상단 점 스위처로 4종 테스트 전환 유지.

### 3) 인스타 그래픽 릴스 3종 기법
- **스튜디오 HDRI + PBR + 가벼운 파티클**: RoomEnvironment 스튜디오 위에서 무광 클레이(roughness 0.95 · env 0.55) vs 복원 물건(도자기/유리/플라스틱: roughness 0.20~0.44 · metalness 0~0.06 · envIntensity 0.96~1.30, 사진 밝기·하이라이트로 광택 추정). Bloom/Volumetric/Motion blur 없음. 진화 흡수·배틀 타격·터치 반응에 부드러운 빛 입자(`effects.motes`) + 클레이 먼지(`dust`) 추가.
- **부착물 시간차 스프링 흔들림**: 진화 부착물마다 감쇠 각스프링 + 지연 히스토리(0.035s → 0.09s → 0.145s)로 본체 가속도를 뒤늦게 따라가며 출렁임(걷기·점프·반응·진화).
- **멀티뷰 3D 복원 물건 미세 요철(범프)맵**: 2~3뷰 Visual Hull 정점에 정면/측면 쿼드런트 UV를 만들고, 촬영 이미지 밝기 + Sobel 엣지 + 하이패스 그레인으로 256×128 범프 캔버스를 자동 생성(`buildReliefCanvas`)해 `bumpMap`으로 적용.

### 4) UI 구성 — 무언어·클린 스튜디오
- 화면을 가리던 텍스트 배지·표정 미리보기 알약 제거. AI 상태는 34×26px 아이콘 칩(점 + 미니 바, 문구는 `aria-label`로만 유지)으로 줄이고 결과 후 3.4초 뒤 자동 숨김. 카메라 오버레이의 안내 문구도 숨기고 3개 뷰 점 + 아이콘 버튼만 유지.
- 하단 엄지 영역 독: **진화(58px) · 촬영(74px, 주 버튼) · 배틀(58px)**.
- 진화 버튼 링을 **3분할 게이지**로: 지금까지의 진화 단계만큼 켜지고, 흡수할 물건이 준비되면 다음 조각이 빛으로 맥동(`segBreath`) + 버튼 글로우/할로. 숫자 없음.
- 상단 좌측 4종 스위처는 작게(반투명) 유지, 우측은 시선·소리·마이크(+조건부 기록/새 생명체)만.

### 5) 액션·모션·타격감
- **탄성 점프**: 준비 동작(웅크림 squash + 뒤로 기울임) → 도약(stretch 팝 + 발밑 먼지) → 체공(살짝 늦게 정점) → 착지 찌부러짐(bounce) + 먼지 파티클. 놀기 점프는 짧은 포물선 이동, 걷기는 작은 통통 걸음.
- **터치 반응**: 펫을 탭하면 즉시 찌부러짐 반동 + 작은 도약 + 강제 눈 깜빡임 + 첫 탭은 호기심 갸우뚱(몸 기울임 선행 → 눈 0.13s 지연)과 반짝 기호, 두 번째 탭은 행복 점프 + 음표, 3연타는 삐짐. 누르고 쓰다듬으면(드래그) 진행 거리에 따라 행복한 기웃 + 반짝 + 웃음 소리, 옆으로 끌면 매달린 듯 기울고, 놓으면 슬라이드 + 착지 먼지.
- **배틀 타격감**: 돌진 예비동작(깊은 웅크림 + 뒤로 젖힘 + 발밑 먼지) → 도약 스트레치 + 이동 먼지 → 충돌 시 히트스탑·카메라 셰이크·충격 링·잉크/빛 입자·먼지 → 공격자 반동 + 상대 넉백/텀블.

## 검증 (2027-01-01)

`downloads/nameless-pet-demo-v7.1-2027-01-01/` — Playwright(헤드리스 1280×800 + 390×844 모바일) 스크린샷 + `verify-report-a.json` / `verify-report-b.json`. **콘솔 에러 0 / 페이지 에러 0.**
- 오프닝: 탭 → 행복 반응 → 방 진입 → `chosen:true` 저장 → 새로고침 시 오프닝 건너뜀. 상단 스위처 4종 전환 OK.
- 다리 밀착: 발 윗면이 몸통 밑면 속에 0.09~0.11 박힘. 크림 비율 1.29:1.
- 진화 부착물 3단계(파랑·초록·크림), 시간차 스프링 최대 0.24rad(슬롯별 지연 0.035/0.09/0.145s).
- 요철맵 A/B: 같은 카메라에서 bump on/off 픽셀 차이 18,456px(>4), 최대 118.
- 실제 포인터: 탭(poke 1, 호기심 기울임, hopY 0.077) / 드래그(스트로크 3회, 놓으면 fling). 호프 궤적: 웅크림 squash −0.143 → 스트레치 +0.202 → 정점 0.24 → 착지 먼지.
- 사진 업로드 2장 → 온디바이스 AI 누끼+라벨(`ashcan`) → `hull2` 복원(요철맵·광택 추정 적용) 확인. localStorage 복원 OK.
- 모바일 390×844: 오프닝 3마리 모두 화면 안, 가로 오버플로 없음, 독 54/68/54px 하단 배치.

## 알려진 한계
- Visual Hull은 오목한 속·손잡이 구멍·안 보이는 뒷면을 추정하지 못함(배지 aria-label에 명시). 뷰 간 스케일은 실루엣 높이로 맞춤.
- 요철맵은 촬영 이미지 밝기/엣지 기반 간이 범프(노멀맵 아님, 정면/측면 2쿼드런트 근사).
- 모바일 실기기 카메라·AI 모델 다운로드(≈44MB+14MB)는 헤드리스에서만 검증.

## 실행

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # dist/ → Vercel
```
