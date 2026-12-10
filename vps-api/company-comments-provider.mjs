// AI company comments for the owner's watchlist: one shared entry per market:symbol (shared by every group).
// Written in batches by Claude Code (no paid AI API, no local LLM). Reading never generates anything: a symbol without an
// entry is reported as missing so it can be handed to the next batch. `generator` is the slot for a future automatic
// writer; it is unused today.
//
// Verification levels (shown on screen):
//   dart-segments   facts checked against the filed OPEN DART XBRL segment revenue (receipt cited)
//   web-sources     checked against the web pages / search summaries listed in sourceReferences (accessed 2026-12-10)
//   model-knowledge written from Claude's training knowledge (to mid-2026); no source opened in this session
// Basis of each driver / watch point: revenue (매출 발생), plan (계획·추진), theme (테마 편입, 실적 아님), unverified (미확인).

const generatedAt = '2026-12-10T06:00:00.000Z'
const accessedAt = '2026-12-10'
const dart = rcept => ({ name: 'OPEN DART 사업보고서 XBRL (부문별 매출)', url: `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${rcept}`, accessedAt, kind: 'filing' })
const web = (name, url) => ({ name, url, accessedAt, kind: 'search-result' })
const d = (text, basis) => ({ text, basis })

const base = { generatedAt, updatedAt: generatedAt, author: 'Claude Code' }
const company = (market, symbol, name, fields) => ({ ...base, key: market + ':' + symbol, market, symbol, name, kind: 'company', ...fields })
const knowledge = { verification: 'model-knowledge', sourceReferences: [], sourceDate: null, knowledgeBasis: '학습 지식(2026년 상반기까지), 공시 원문 대조 전' }

export const companyComments = [
  // ---- The owner's collected symbols (DART queue on 2026-12-10) ----
  company('KR', '005930', '삼성전자', {
    sector: '반도체·전자', themes: ['반도체·AI', '메모리', '스마트폰·가전'],
    businessSummary: 'DX(스마트폰·가전) 51.7%, DS(반도체) 35.8%, SDC(디스플레이) 8.2%, Harman 4.3% (2025년 부문 매출, 조정 전 합계 대비)',
    aiComment: '매출은 완제품(DX)이 52%로 가장 크지만 2025년 영업이익은 반도체(DS) 24.9조원으로 DX의 약 2배여서, 메모리 업황이 실적을 좌우하는 구조다.',
    keyDrivers: [d('메모리 반도체 수익성: DS 영업이익 24.9조원(2025)', 'revenue'), d('스마트폰·가전 판매(DX 매출 188.0조원, 2025)', 'revenue')],
    watchPoints: [d('메모리 가격 사이클과 고부가 메모리 비중', 'unverified'), d('DX 영업이익률 약 6.8%(2025)로 수익성이 낮은 편', 'revenue')],
    verification: 'dart-segments', sourceReferences: [dart('20260310002820')], sourceDate: '2026-03-10',
  }),
  company('KR', '006340', '대원전선', {
    sector: '전선', themes: ['전력 인프라', '자동차부품'],
    businessSummary: '전선 부문 84.4%, 자동차부품 부문 15.6% (2025년 연결 부문 매출 합계 6,245억원)',
    aiComment: '전력·통신 케이블을 만드는 전선 업체로 2025년 매출의 84%가 전선 부문이며, 나머지 16%는 자동차부품 부문에서 나온다. 전력망 투자 수요의 영향을 받는다.',
    keyDrivers: [d('전력선·통신선 판매(전선 부문 5,273억원, 2025)', 'revenue'), d('자동차 전선·부품(자동차부품 부문 972억원, 2025)', 'revenue')],
    watchPoints: [d('AI·전력망 수혜 기대는 테마 성격으로 실적 연결 여부 확인 필요', 'theme'), d('자동차부품 부문 구성(알루미늄휠 편입 여부)은 자료마다 달라 미확인', 'unverified')],
    verification: 'dart-segments', sourceDate: '2026-03-31',
    sourceReferences: [dart('20260331003244'), web('비즈니스리포트 기업 분석', 'http://www.businessreport.kr/news/articleView.html?idxno=44494')],
  }),
  company('KR', '034020', '두산에너빌리티', {
    sector: '발전설비', themes: ['원자력·에너지', '가스터빈', '건설장비(자회사)'],
    businessSummary: '연결 부문 매출: 두산밥캣 50.6%, 두산에너빌리티 46.8%, 두산퓨얼셀 2.6% (2025년, 조정 전 합계 대비)',
    aiComment: '원전 주기기·가스터빈 등 발전설비가 본업이지만 2025년 연결 매출의 절반(51%)은 자회사 두산밥캣의 건설장비에서 나오며, 두산퓨얼셀은 영업손실이다.',
    keyDrivers: [d('발전설비 본업(부문 매출 8.1조원, 영업이익 3,023억원, 2025)', 'revenue'), d('원전·가스터빈 신규 수주', 'plan')],
    watchPoints: [d('두산밥캣 실적이 연결 손익의 큰 몫(영업이익 6,861억원, 2025)', 'revenue'), d('두산퓨얼셀 영업손실 1,057억원(2025)', 'revenue')],
    verification: 'dart-segments', sourceReferences: [dart('20260320001246')], sourceDate: '2026-03-20',
  }),
  company('KR', '150900', '파수AI', {
    sector: '보안 소프트웨어', themes: ['사이버보안', 'AI 데이터 보안'],
    businessSummary: '문서보안(DRM)·데이터 유출방지·개인정보 비식별화 소프트웨어, 기업용 LLM(엘름), 생성형 AI 정보유출 방지(AI-R DLP)',
    aiComment: '문서보안(DRM)·유출방지 소프트웨어가 기존 매출 기반이며, 2026년 3월 사명을 파수AI로 바꾸고 기업용 LLM·AI 데이터 보안으로 사업 확장을 추진 중이다.',
    keyDrivers: [d('문서보안·데이터 보호 소프트웨어 판매', 'revenue'), d('기업용 LLM·AI 거버넌스·에이전틱 AI 도입 지원', 'plan')],
    watchPoints: [d('AI 신사업의 실제 매출 기여 규모는 미확인', 'unverified'), d('미국 법인과 현지 컨설팅사 합병(심볼로직) 이후 해외 성과', 'plan')],
    verification: 'web-sources', sourceDate: '2026-03-30',
    sourceReferences: [web('파수 보도자료: 파수AI로 사명 변경', 'https://www.fasoo.ai/press-release/20260330'), web('블로터: AI-R DLP 수상', 'https://www.bloter.net/news/articleView.html?idxno=675566'), web('보안뉴스: 사명 변경', 'https://www.boannews.com/news/articleView.html?idxno=142904')],
  }),
  company('KR', '263860', '지니언스', {
    sector: '보안 소프트웨어', themes: ['사이버보안', '제로트러스트'],
    businessSummary: '네트워크 접근제어(NAC)가 제품 매출의 약 80%, 엔드포인트 탐지·대응(EDR) 약 15% (보도 기준), ZTNA·통합 플랫폼(GSP)',
    aiComment: '네트워크 접근제어(NAC)가 제품 매출의 약 80%를 차지하는 국내 NAC 선두 업체로, EDR·ZTNA를 묶은 통합 플랫폼과 구독형 판매로 성장을 노린다.',
    keyDrivers: [d('NAC 라이선스 판매(공공 조달 점유율 높음)', 'revenue'), d('EDR 확대(금융권 보안 투자 수혜 전망)', 'revenue'), d('통합 플랫폼·구독형 전환', 'plan')],
    watchPoints: [d('EDR 공공 점유율 수치가 자료마다 달라(78% vs 49%) 미확인', 'unverified'), d('공공 조달 예산 집행 시기에 따른 분기 실적 편차', 'unverified')],
    verification: 'web-sources', sourceDate: '2026-10-28',
    sourceReferences: [web('블로터: 구독형 사업 확장', 'https://www.bloter.net/news/articleView.html?idxno=678404'), web('아시아경제: 금융권 EDR 수혜 분석', 'https://view.asiae.co.kr/en/article/2026102808052664779'), web('디지털투데이: 신영증권 분석', 'https://www.digitaltoday.co.kr/news/articleView.html?idxno=578077')],
  }),
  company('KR', '131760', '파인텍', {
    sector: '디스플레이 장비·부품', themes: ['OLED 장비', '2차전지 장비'],
    businessSummary: 'OLED 본딩 장비(국내 장비사업부), 디지타이저·터치 부품(베트남 부품사업부), 2차전지 제조장비',
    aiComment: 'OLED 본딩 장비와 디지타이저·터치 부품이 주력이고 2차전지 제조장비도 공급한다. 디스플레이 업체의 투자 일정에 따라 수주와 매출 변동이 크다.',
    keyDrivers: [d('삼성디스플레이 등 OLED 본딩 장비 수주', 'revenue'), d('2차전지 자동화 설비 수주', 'revenue'), d('본딩 기술을 응용한 조리 자동화 로봇', 'plan')],
    watchPoints: [d('디스플레이 투자 지연 시 수주잔고 감소(2025년 상반기 사례)', 'revenue'), d('부문별 매출 비중은 기준 시점이 불분명해 미확인', 'unverified')],
    verification: 'web-sources', sourceDate: '2025-09-29',
    sourceReferences: [web('교보증권 탐방 리포트(2025-09-29)', 'https://www.iprovest.com/upload/research/report/cominf/20250929/20250929_131760_20180044_500.pdf'), web('이데일리: 삼성디스플레이 본딩장비 수주', 'https://edaily.co.kr/News/Read?mediaCodeNo=257&newsId=02728966619408016')],
  }),
  company('KR', '289220', '자이언트스텝', {
    sector: '콘텐츠 제작', themes: ['VFX', '버추얼 프로덕션', 'XR'],
    businessSummary: '광고 VFX, 영화·드라마 VFX, 리얼타임 콘텐츠(버추얼 휴먼·XR 라이브·미디어아트); 콘텐츠 제작 매출 비중 79.6%(2025 사업보고서)',
    aiComment: '광고·영화·드라마 VFX 제작이 매출의 대부분이며, 버추얼 휴먼·XR 등 리얼타임 콘텐츠는 아직 수익화 초기 단계로 평가된다. 영화 시장 침체가 부담이다.',
    keyDrivers: [d('광고 VFX 수주', 'revenue'), d('리얼타임 콘텐츠·버추얼 스튜디오 사업화', 'plan')],
    watchPoints: [d('영화·드라마 VFX 수요 둔화', 'revenue'), d('리얼타임 콘텐츠 매출 규모는 미확인', 'unverified')],
    verification: 'web-sources', sourceDate: '2026-03-23',
    sourceReferences: [web('KIND 사업보고서(2026-03-23)', 'https://kind.krx.co.kr/external/2026/03/23/001743/20260323007391/11011.htm')],
  }),
  company('KR', '438700', '버넥트', {
    sector: '산업용 XR 소프트웨어', themes: ['XR', '디지털트윈', '로봇(협력)'],
    businessSummary: '산업 현장 원격협업(Remote), 노코드 XR 콘텐츠 제작(Make), 3D 디지털트윈(Twin), 비전 SDK(Track)',
    aiComment: '원격협업·디지털트윈 등 산업 현장용 XR 소프트웨어 업체로, 2023년 기술특례로 상장한 만큼 실제 매출 규모 확대와 적자 축소 여부가 핵심 관찰 대상이다.',
    keyDrivers: [d('에너지·제조·국방 현장 XR 솔루션 공급', 'revenue'), d('휴머노이드 로봇 업체(유니트리)와 협력', 'theme')],
    watchPoints: [d('매출 규모와 손익은 이번 조사에서 미확인', 'unverified'), d('한화의 투자(2대 주주)와 그룹 내 수요 연결 여부', 'unverified')],
    verification: 'web-sources', sourceDate: null,
    sourceReferences: [web('위키백과: 버넥트', 'https://ko.wikipedia.org/wiki/%EB%B2%84%EB%84%A5%ED%8A%B8'), web('버넥트 제품 소개', 'https://old.virnect.com/products/productsMain')],
  }),
  company('KR', '041460', '한국전자인증', {
    sector: '전자인증', themes: ['인증·보안', 'AI 로보틱스(자회사)'],
    businessSummary: '공동인증서·SSL 서버인증서 발급(자체 브랜드 TuringSign 포함), 생체인증·DID, 해외 자회사의 AI 로보틱스 개발',
    aiComment: '공동인증서·SSL 서버인증서 발급이 핵심 수익원인 인증 업체로, AI 로보틱스는 해외 자회사를 통한 신사업이라 실적 기여는 아직 확인되지 않는다.',
    keyDrivers: [d('공동인증서·SSL 인증서 발급 수수료', 'revenue'), d('양자내성암호 PKI·생체인증 신제품', 'plan')],
    watchPoints: [d('AI 로보틱스 자회사(AIBrain 등)의 매출·손실 규모 미확인', 'unverified'), d('매출 감소 추세 보도(2024)', 'unverified')],
    verification: 'web-sources', sourceDate: null,
    sourceReferences: [web('한국전자인증 회사 소개', 'https://www.crosscert.com/company/06_1_04.jsp'), web('뉴스워커: 디지털인증 진단', 'http://www.newsworker.co.kr/news/articleView.html?idxno=376704')],
  }),
  company('KR', '067920', '이글루', {
    sector: '보안 서비스·솔루션', themes: ['사이버보안', 'AI 보안관제'],
    businessSummary: 'SIEM(스파이더 TM)·SOAR 솔루션, 보안관제 서비스, AI 보안관제, 오픈 XDR',
    aiComment: '국내 SIEM(보안 정보·이벤트 관리) 1세대 업체로 보안관제 서비스와 솔루션이 사업 기반이며, AI 보안관제·오픈 XDR로 제품 고도화를 추진하고 있다.',
    keyDrivers: [d('SIEM 솔루션과 보안관제 서비스', 'revenue'), d('AI 기반 오픈 XDR', 'plan')],
    watchPoints: [d('2026년 최신 사업 현황·매출 구성은 이번 조사에서 미확인', 'unverified'), d('관제 서비스 인력 비용과 수익성', 'unverified')],
    verification: 'web-sources', sourceDate: '2025-04-15',
    sourceReferences: [web('ZDNet: SIEM과 보안관제 선구자(2025)', 'https://zdnet.co.kr/view/?no=20250415144106'), web('이글루 보도자료: 사명 변경', 'https://www.igloo.co.kr/newsroom/press/%EB%B3%B4%EC%95%88%EA%B3%BC-%EB%8D%B0%EC%9D%B4%ED%84%B0%EB%A5%BC-%EC%95%84%EC%9A%B0%EB%A5%B4%EB%8A%94-%ED%98%81%EC%8B%A0%EC%A0%81%EC%9D%B8-%EB%94%94%EC%A7%80%ED%84%B8-%EA%B2%BD%ED%97%98-%EC%A0%9C/')],
  }),

  // ---- Sector examples (model knowledge; stable core-business statements only, no figures) ----
  ...[
    ['000660', 'SK하이닉스', '메모리 반도체', ['반도체·AI', 'HBM'], 'D램·낸드플래시 메모리',
      'D램과 낸드플래시를 만드는 메모리 전문 업체로, AI 서버용 HBM(고대역폭메모리) 공급 경쟁력이 실적과 주가를 좌우하는 핵심 요인이다.',
      [d('AI 서버용 HBM 판매', 'revenue'), d('범용 D램·낸드 가격', 'revenue')], [d('메모리 가격 사이클', 'unverified'), d('HBM 경쟁사 추격 속도', 'unverified')]],
    ['042700', '한미반도체', '반도체 장비', ['반도체·AI', 'HBM'], 'HBM용 TC 본더 등 반도체 후공정 장비',
      'HBM 생산에 쓰이는 TC 본더 등 반도체 후공정 장비 업체로, 주요 메모리 고객사의 HBM 증설 규모와 발주 시점에 실적이 크게 연동된다.',
      [d('HBM용 TC 본더 판매', 'revenue')], [d('고객사 집중도와 경쟁 장비사 진입', 'unverified')]],
    ['267260', 'HD현대일렉트릭', '전력기기', ['전력 인프라'], '변압기·차단기·배전기기',
      '초고압 변압기·차단기 등 전력기기 업체로, 북미 노후 전력망 교체와 데이터센터 전력 수요 증가가 수주와 실적을 이끌고 있다.',
      [d('북미 변압기 수주', 'revenue')], [d('수주잔고 소진 속도와 증설 일정', 'unverified')]],
    ['010120', 'LS ELECTRIC', '전력기기·자동화', ['전력 인프라'], '배전반·차단기 등 전력기기, PLC 등 자동화 기기',
      '배전반·차단기 등 전력기기와 PLC 등 산업 자동화 기기를 공급하며, 북미 데이터센터·전력망 투자 확대가 성장 동력으로 꼽힌다.',
      [d('전력기기 수출', 'revenue'), d('자동화 기기', 'revenue')], [d('북미 프로젝트 수주 지속성', 'unverified')]],
    ['298040', '효성중공업', '중공업·건설', ['전력 인프라'], '초고압 변압기·차단기(중공업), 건설',
      '초고압 변압기·차단기 중심의 중공업 부문과 건설 부문을 함께 영위하며, 전력기기 수출 증가가 실적 개선을 이끌고 건설 경기는 부담 요인이다.',
      [d('초고압 변압기 수출', 'revenue')], [d('건설 부문 수익성', 'unverified')]],
    ['052690', '한전기술', '원전 엔지니어링', ['원자력·에너지'], '원자력발전소 설계·엔지니어링',
      '원자력발전소 종합설계와 원자로 계통설계를 맡는 엔지니어링 공기업으로, 국내외 신규 원전 프로젝트의 착수와 설계 용역 수주가 실적을 좌우한다.',
      [d('원전 설계 용역', 'revenue'), d('해외 원전 수출 프로젝트', 'plan')], [d('신규 원전 일정 지연 여부', 'unverified')]],
    ['015760', '한국전력', '전력 공기업', ['원자력·에너지', '전력 인프라'], '전력 송배전·판매',
      '국내 전력 송배전과 판매를 독점하는 공기업으로, 발전 연료비와 정부가 결정하는 전기요금 수준이 수익성과 누적 부채 축소 속도를 좌우한다.',
      [d('전기요금 조정', 'unverified')], [d('연료비(LNG·석탄) 가격', 'unverified'), d('송배전망 투자 부담', 'unverified')]],
    ['053800', '안랩', '보안 소프트웨어', ['사이버보안'], 'V3 등 엔드포인트 보안, 네트워크 보안, 보안관제',
      'V3 백신으로 알려진 국내 대표 보안 소프트웨어 업체로, 엔드포인트·네트워크 보안 제품과 보안관제 서비스를 함께 제공하며 공공·기업 수요가 기반이다.',
      [d('엔드포인트 보안 제품', 'revenue')], [d('클라우드·구독형 전환 속도', 'unverified')]],
    ['012450', '한화에어로스페이스', '방산·항공', ['방산·우주항공'], 'K9 자주포 등 지상 방산, 항공기 엔진',
      'K9 자주포·레드백 장갑차 등 지상 방산과 항공기 엔진 사업을 영위하며, 유럽·중동 등 해외 수출 계약의 인도와 신규 수주가 실적을 이끈다.',
      [d('지상 방산 수출', 'revenue')], [d('수출 인도 일정과 환율', 'unverified')]],
    ['079550', 'LIG넥스원', '방산', ['방산·우주항공'], '정밀유도무기(천궁 등), 감시정찰',
      '천궁 등 정밀유도무기와 감시정찰 장비를 만드는 방산 업체로, 중동 지역 수출 계약의 매출 인식 속도가 향후 실적의 핵심 관찰 요소다.',
      [d('유도무기 수출', 'revenue')], [d('수출 계약 매출 인식 시점', 'unverified')]],
    ['047810', '한국항공우주', '항공기 제조', ['방산·우주항공'], 'KF-21·FA-50 등 군용기, 민항기 기체 부품',
      'FA-50·KF-21 등 군용기 개발·생산과 민항기 기체 부품을 공급하며, 경공격기 수출과 KF-21 양산 일정이 성장의 핵심이다.',
      [d('FA-50 수출', 'revenue'), d('KF-21 양산', 'plan')], [d('개발·양산 일정 지연', 'unverified')]],
    ['329180', 'HD현대중공업', '조선', ['조선·해양'], 'LNG선 등 상선, 함정, 해양플랜트, 선박엔진',
      'LNG운반선 등 상선과 함정·해양플랜트·선박엔진을 만드는 조선 업체로, 선가 상승기에 수주한 물량의 건조가 수익성 개선으로 이어지고 있다.',
      [d('고선가 수주 물량 건조', 'revenue'), d('미국 함정 MRO 등 특수선', 'plan')], [d('후판 가격과 인건비', 'unverified')]],
    ['042660', '한화오션', '조선', ['조선·해양', '방산·우주항공'], 'LNG선 등 상선, 잠수함·함정, 해양설비',
      'LNG운반선 등 상선과 잠수함·함정 등 특수선을 건조하는 옛 대우조선해양으로, 상선 수익성 회복과 해외 잠수함 수주 성과가 핵심 관찰 요소다.',
      [d('상선 건조', 'revenue'), d('해외 잠수함·함정 수주', 'plan')], [d('흑자 기조 유지 여부', 'unverified')]],
    ['010140', '삼성중공업', '조선', ['조선·해양'], 'LNG선·FLNG 등 해양설비',
      'LNG운반선과 FLNG(부유식 LNG 생산설비) 등 해양설비에 강점이 있는 조선 업체로, 대형 해양 프로젝트 수주가 실적 변동의 큰 요인이다.',
      [d('LNG선 건조', 'revenue'), d('FLNG 수주', 'revenue')], [d('해양 프로젝트 공정 리스크', 'unverified')]],
    ['373220', 'LG에너지솔루션', '2차전지', ['이차전지'], '전기차·ESS용 배터리 셀',
      '전기차·ESS용 배터리 셀을 만드는 국내 최대 2차전지 업체로, 북미 공장 가동률과 ESS 수주가 전기차 수요 둔화를 얼마나 상쇄하는지가 관건이다.',
      [d('ESS용 배터리 수주', 'revenue'), d('북미 생산 세액공제', 'unverified')], [d('전기차 수요 둔화', 'unverified')]],
    ['006400', '삼성SDI', '2차전지', ['이차전지'], '각형 배터리 셀(EV·ESS), 전자재료',
      '각형 배터리 셀을 중심으로 전기차·ESS용 전지와 전자재료를 공급하며, 전기차 수요 둔화 속에 ESS·북미 합작공장 가동이 실적 회복의 변수다.',
      [d('ESS·전기차 배터리', 'revenue')], [d('공장 가동률과 수익성', 'unverified')]],
    ['247540', '에코프로비엠', '2차전지 소재', ['이차전지'], '하이니켈 양극재',
      '전기차 배터리용 하이니켈 양극재 전문 업체로, 리튬 등 원재료 가격과 주요 배터리 고객사의 주문량 변화에 실적이 민감하게 반응한다.',
      [d('양극재 판매', 'revenue')], [d('리튬·니켈 가격', 'unverified'), d('고객사 재고 조정', 'unverified')]],
    ['207940', '삼성바이오로직스', '바이오 CDMO', ['바이오·헬스케어'], '바이오의약품 위탁개발생산(CDMO)',
      '글로벌 제약사의 바이오의약품을 위탁 생산하는 CDMO 업체로, 대규모 생산 설비의 증설과 장기 수주 계약 확대가 성장의 핵심 동력이다.',
      [d('CDMO 수주', 'revenue'), d('신규 공장 가동', 'plan')], [d('미국 의약품 관세·정책', 'unverified')]],
    ['068270', '셀트리온', '바이오의약품', ['바이오·헬스케어'], '항체 바이오시밀러, 신약(짐펜트라 등)',
      '항체 바이오시밀러 개발·판매가 주력이며, 미국 신약으로 출시한 짐펜트라 등 고수익 제품의 처방 확대가 수익성 개선의 관건이다.',
      [d('바이오시밀러 판매', 'revenue'), d('신약 처방 확대', 'unverified')], [d('바이오시밀러 가격 경쟁', 'unverified')]],
    ['196170', '알테오젠', '바이오 플랫폼', ['바이오·헬스케어'], '정맥주사를 피하주사로 바꾸는 플랫폼 기술(ALT-B4) 기술이전',
      '정맥주사 의약품을 피하주사로 바꾸는 플랫폼 기술을 글로벌 제약사에 이전해 계약금·마일스톤·로열티를 받는 구조로, 파트너 제품 상업화가 핵심이다.',
      [d('기술이전 계약금·마일스톤', 'revenue'), d('파트너 제품 출시 후 로열티', 'plan')], [d('특허 분쟁 여부', 'unverified')]],
    ['105560', 'KB금융', '금융지주', ['금융·보험'], '은행·카드·증권·보험',
      'KB국민은행을 중심으로 카드·증권·보험 계열사를 둔 금융지주로, 순이자마진과 대손비용 그리고 배당·자사주 등 주주환원 규모가 핵심 관찰 요소다.',
      [d('은행 이자이익', 'revenue'), d('주주환원 확대', 'plan')], [d('금리 하락 시 순이자마진 축소', 'unverified')]],
    ['055550', '신한지주', '금융지주', ['금융·보험'], '은행·카드·증권·보험',
      '신한은행을 중심으로 카드·증권·보험 계열사를 둔 금융지주로, 이자이익과 비이자이익의 균형, 자본비율 관리와 주주환원 정책이 주요 관전 포인트다.',
      [d('은행 이자이익', 'revenue')], [d('대손비용과 부동산 PF 리스크', 'unverified')]],
    ['032830', '삼성생명', '생명보험', ['금융·보험'], '생명보험, 투자 자산(삼성전자 지분 등)',
      '국내 최대 생명보험사로 보험 이익과 투자 이익이 실적의 양축이며, 보유한 삼성전자 지분 가치와 회계 처리 이슈가 기업가치에 큰 영향을 준다.',
      [d('보험 계약 이익', 'revenue'), d('투자 이익', 'revenue')], [d('삼성전자 지분 관련 회계·지배구조 이슈', 'unverified')]],
    ['277810', '레인보우로보틱스', '로봇', ['로봇·자동화'], '협동로봇, 휴머노이드·이족보행 로봇',
      '협동로봇과 휴머노이드 기술을 보유한 로봇 업체로 삼성전자가 최대주주에 올랐으며, 그룹 내 로봇 사업 연계가 기대와 함께 주가를 움직인다.',
      [d('협동로봇 판매', 'revenue'), d('삼성전자와 휴머노이드 협력', 'theme')], [d('현재 매출 규모 대비 높은 기대', 'unverified')]],
    ['454910', '두산로보틱스', '로봇', ['로봇·자동화'], '협동로봇',
      '협동로봇 제조 업체로 제품 라인업과 해외 판매망을 갖췄지만 아직 적자 상태여서, 매출 성장과 흑자 전환 시점이 핵심 관찰 요소다.',
      [d('협동로봇 판매', 'revenue'), d('AI 기반 로봇 솔루션', 'plan')], [d('적자 지속 여부', 'unverified')]],
    ['035420', 'NAVER', '인터넷 플랫폼', ['플랫폼·소프트웨어'], '검색 광고, 커머스, 핀테크, 콘텐츠, 클라우드',
      '검색 광고와 커머스가 핵심 수익원인 국내 1위 인터넷 플랫폼으로, 자체 AI 모델의 서비스 접목과 커머스 경쟁력 유지가 성장의 관건이다.',
      [d('검색 광고·커머스', 'revenue'), d('AI 서비스·클라우드', 'plan')], [d('해외 커머스 플랫폼과의 경쟁', 'unverified')]],
    ['035720', '카카오', '인터넷 플랫폼', ['플랫폼·소프트웨어'], '카카오톡 광고·커머스, 콘텐츠(음악·웹툰 등), 모빌리티·금융 계열사',
      '카카오톡 기반 광고·커머스가 본업이며 콘텐츠·모빌리티·금융 계열사를 거느린 플랫폼 그룹으로, 카카오톡 개편과 AI 서비스의 수익화가 관전 포인트다.',
      [d('카카오톡 광고', 'revenue'), d('AI 서비스 접목', 'plan')], [d('계열사 지배구조·사법 리스크', 'unverified')]],
    ['018260', '삼성에스디에스', 'IT 서비스', ['플랫폼·소프트웨어'], 'IT 서비스·클라우드, 물류(첼로스퀘어)',
      '삼성 계열사 대상 IT 서비스와 클라우드, 디지털 물류 사업을 영위하며, 생성형 AI·클라우드 전환 수요를 외부 고객 매출로 넓히는 것이 과제다.',
      [d('클라우드 서비스', 'revenue'), d('생성형 AI 사업', 'plan')], [d('물류 사업 운임 변동', 'unverified')]],
  ].map(([symbol, name, sector, themes, businessSummary, aiComment, keyDrivers, watchPoints]) =>
    company('KR', symbol, name, { sector, themes, businessSummary, aiComment, keyDrivers, watchPoints, ...knowledge })),

  // ---- US ----
  ...[
    ['NVDA', 'NVIDIA', '반도체', ['반도체·AI', '미국 기술주'], '데이터센터 GPU·네트워킹, 게이밍 GPU, 자동차',
      'AI 학습·추론용 데이터센터 GPU와 네트워킹이 매출의 대부분을 차지하며, 대형 클라우드 업체의 AI 설비투자 지속 여부가 실적의 핵심 변수다.',
      [d('데이터센터 GPU', 'revenue')], [d('대형 고객사 설비투자 사이클', 'unverified'), d('중국 수출 규제', 'unverified')]],
    ['MSFT', 'Microsoft', '소프트웨어·클라우드', ['플랫폼·소프트웨어', '미국 기술주'], 'Azure 클라우드, Microsoft 365, Windows, 게임',
      'Azure 클라우드와 Microsoft 365 등 기업용 소프트웨어가 핵심이며, AI 서비스 수요가 클라우드 성장을 이끄는 반면 대규모 데이터센터 투자 부담도 커지고 있다.',
      [d('Azure 클라우드', 'revenue'), d('Copilot 등 AI 구독', 'plan')], [d('데이터센터 투자 대비 수익성', 'unverified')]],
    ['AAPL', 'Apple', '하드웨어·서비스', ['미국 기술주'], 'iPhone, Mac·iPad·웨어러블, 서비스(앱스토어 등)',
      'iPhone이 매출의 절반가량을 차지하고 앱스토어 등 서비스 매출이 이익률을 높이는 구조로, AI 기능 탑재에 따른 교체 수요가 관찰 포인트다.',
      [d('iPhone 판매', 'revenue'), d('서비스 매출', 'revenue')], [d('앱스토어 규제', 'unverified'), d('중국 판매', 'unverified')]],
    ['GOOGL', 'Alphabet', '인터넷·클라우드', ['플랫폼·소프트웨어', '미국 기술주'], '검색·유튜브 광고, Google Cloud',
      '검색과 유튜브 광고가 매출의 중심이며 Google Cloud가 성장 축으로, 생성형 AI 검색 변화 속에서 광고 수익을 지켜낼 수 있을지가 관건이다.',
      [d('검색·유튜브 광고', 'revenue'), d('Google Cloud', 'revenue')], [d('반독점 소송 결과', 'unverified')]],
    ['AMZN', 'Amazon', '이커머스·클라우드', ['플랫폼·소프트웨어', '미국 기술주'], '온라인 커머스, AWS 클라우드, 광고',
      '온라인 커머스가 매출의 다수를 차지하지만 영업이익은 AWS 클라우드의 비중이 커서, AWS 성장률과 광고 사업 확대가 기업가치의 핵심이다.',
      [d('AWS 클라우드', 'revenue'), d('광고', 'revenue')], [d('AI 데이터센터 투자 부담', 'unverified')]],
    ['DELL', 'Dell Technologies', 'IT 하드웨어', ['미국 기술주', '반도체·AI'], '서버·스토리지(ISG), PC(CSG)',
      '서버·스토리지와 PC를 판매하는 IT 하드웨어 업체로, AI 서버 수주가 매출 성장을 이끌지만 AI 서버는 이익률이 낮아 수익성 관리가 관찰 요소다.',
      [d('AI 서버 판매', 'revenue')], [d('PC 교체 수요', 'unverified'), d('AI 서버 마진', 'unverified')]],
    ['V', 'Visa', '결제 네트워크', ['금융·보험', '미국 기술주'], '카드 결제 네트워크 수수료',
      '전 세계 카드 결제를 처리하는 네트워크 사업자로 결제액과 거래 건수에 비례한 수수료가 매출이며, 해외 결제 증가와 규제 동향이 관찰 요소다.',
      [d('결제 처리 수수료', 'revenue')], [d('수수료 규제·소송', 'unverified')]],
    ['BRK-B', 'Berkshire Hathaway B', '복합기업', ['금융·보험'], '보험, BNSF 철도, 에너지, 제조·유통, 상장주식 투자',
      '보험·철도·에너지 등 자회사 영업이익과 대규모 상장주식 투자로 구성된 복합기업으로, 경영진 세대교체 이후 막대한 현금의 활용 방향이 관찰 포인트다.',
      [d('보험 플로트 운용', 'revenue')], [d('현금성 자산 활용', 'unverified'), d('경영진 승계', 'unverified')]],
  ].map(([symbol, name, sector, themes, businessSummary, aiComment, keyDrivers, watchPoints]) =>
    company('US', symbol, name, { sector, themes, businessSummary, aiComment, keyDrivers, watchPoints, ...knowledge })),

  // ---- ETFs: tracked index, holdings and product features instead of business areas ----
  { ...base, key: 'US:VOO', market: 'US', symbol: 'VOO', name: 'Vanguard S&P 500 ETF', kind: 'etf', sector: 'ETF', themes: ['ETF', '미국 대형주'],
    etf: { index: 'S&P 500', holdings: '미국 대형주 약 500종목(시가총액 가중)', features: '저보수 지수 추종, 분기 배당' },
    businessSummary: 'S&P 500 지수 추종 · 미국 대형주 약 500종목 · 저보수',
    aiComment: 'S&P 500 지수를 추종하는 저보수 ETF로 미국 대형주 약 500종목에 시가총액 비중대로 투자하며, 상위 대형 기술주의 비중이 높아 이들의 흐름에 민감하다.',
    keyDrivers: [d('미국 대형주 이익 성장', 'unverified')], watchPoints: [d('상위 종목 집중도', 'unverified'), d('원·달러 환율(원화 기준 수익률)', 'unverified')],
    ...knowledge },
  { ...base, key: 'US:SCHD', market: 'US', symbol: 'SCHD', name: 'Schwab U.S. Dividend Equity ETF', kind: 'etf', sector: 'ETF', themes: ['ETF', '배당'],
    etf: { index: 'Dow Jones U.S. Dividend 100', holdings: '배당 지속성·재무 건전성 기준으로 고른 미국 배당주 약 100종목', features: '저보수, 분기 배당, 연 1회 종목 재구성' },
    businessSummary: 'Dow Jones U.S. Dividend 100 지수 추종 · 미국 배당주 약 100종목',
    aiComment: '배당 지속성과 재무 건전성을 기준으로 고른 미국 배당주 약 100종목의 지수를 추종하는 ETF로, 기술주 비중이 낮아 S&P 500과 수익률 흐름이 다르다.',
    keyDrivers: [d('편입 기업의 배당 성장', 'unverified')], watchPoints: [d('연 1회 종목 재구성에 따른 업종 비중 변화', 'unverified'), d('원·달러 환율', 'unverified')],
    ...knowledge },
]

const byKey = new Map(companyComments.map(entry => [entry.key, entry]))
const verificationLabel = { 'dart-segments': '공시 부문 매출 확인', 'web-sources': '웹 검색 요약 확인(원문 미열람)', 'model-knowledge': '학습 지식 기반(원문 대조 전)' }

export function createCompanyComments({ entries = byKey, generator } = {}) {
  void generator // future automatic writer; reading never generates
  return listings => ({
    items: listings.map(({ market, symbol }) => {
      const entry = entries.get(market + ':' + symbol)
      return entry ? { ...entry, status: 'available', verificationLabel: verificationLabel[entry.verification] }
        : { key: market + ':' + symbol, market, symbol, status: 'missing' }
    }),
  })
}
