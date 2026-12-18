// Provider data-access registry: what each source is, what its published terms allow, and who sees it in this app today.
// Descriptive only: nothing here changes what is served. A mismatch (members see data the terms do not clearly allow) is
// flagged for the owner to decide; exposure changes are an owner decision, never automatic.
// Terms were read on 2026-12-10 (see ops/PROVIDER-REVIEW-20261210.txt for quotes). 'unverified' = terms not readable/unclear.

export const termsCheckedAt = '2026-12-10'

/** @typedef {'members' | 'owner' | 'none'} Exposure */
export const providerAccess = [
  { provider: 'krx', name: 'KRX OPEN API', officialApi: true, status: 'active', exposure: 'members',
    dataAccessScope: 'non-commercial', redistributionAllowed: false, caching: 'not-stated', attribution: '한국거래소 통계정보 사용 명시 (제10조③)',
    rateLimit: '키당 1일 10,000회 (제8조④)', termsRef: 'https://openapi.krx.co.kr/contents/OPP/INFO/OPPINFO002.jsp',
    note: '제6조② 비상업적 목적만, 제11조② 제공받은 정보를 제3자에게 제공할 수 없음' },
  { provider: 'dart', name: 'OPEN DART', officialApi: true, status: 'active', exposure: 'members',
    dataAccessScope: 'public-data', redistributionAllowed: 'unverified', caching: 'not-stated', attribution: 'not-stated',
    rateLimit: '오류 020: 일반적으로 20,000건 이상 요청 시', termsRef: 'https://opendart.fss.or.kr/intro/terms.do',
    note: '약관에 재배포 조항 없음, 저작권법·공공데이터법 준용 (제16조④)' },
  { provider: 'ecos', name: '한국은행 ECOS', officialApi: true, status: 'active', exposure: 'members',
    dataAccessScope: 'public-data', redistributionAllowed: 'unverified', caching: 'unverified', attribution: 'unverified',
    rateLimit: 'unverified', termsRef: 'https://ecos.bok.or.kr/api/', note: '약관 페이지가 JS 렌더링이라 미확인' },
  { provider: 'fred', name: 'FRED', officialApi: true, status: 'active', exposure: 'members',
    dataAccessScope: 'personal-non-commercial', redistributionAllowed: false, caching: 'prohibited',
    attribution: 'This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.',
    rateLimit: 'not-stated', termsRef: 'https://fred.stlouisfed.org/legal/',
    note: 'API 결과 저장·캐싱 금지 조항, 개인·비상업 이용, 제3자 저작권 시리즈는 별도 허가' },
  { provider: 'sec', name: 'SEC EDGAR', officialApi: true, status: 'active', exposure: 'members',
    dataAccessScope: 'public', redistributionAllowed: true, caching: 'not-stated', attribution: 'SEC 로고·EDGAR 상표 사용 금지',
    rateLimit: '초당 10회, User-Agent 선언 필수', termsRef: 'https://www.sec.gov/os/accessing-edgar-data',
    note: 'public information, may be copied or further distributed' },
  { provider: 'fx', name: 'Frankfurter (ECB)', officialApi: false, status: 'active', exposure: 'members',
    dataAccessScope: 'public', redistributionAllowed: true, caching: 'allowed', attribution: 'ECB 출처 표기 (ECB 재사용 조건)',
    rateLimit: '할당량 없음, 남용 방지 제한', termsRef: 'https://frankfurter.dev/license/',
    note: 'Frankfurter는 무료 공개 서비스(공식 기관 API 아님), 원천 ECB' },
  { provider: 'yfinance', name: 'yfinance (Yahoo Finance)', officialApi: false, status: 'active', exposure: 'members',
    dataAccessScope: 'personal-use', redistributionAllowed: false, caching: 'not-stated', attribution: '—',
    rateLimit: 'not-stated', termsRef: 'https://legal.yahoo.com/us/en/yahoo/terms/otos/index.html',
    note: '비공식 래퍼. Yahoo 약관: 자동 수집·상업적 재사용은 사전 서면 허가 필요' },
  { provider: 'toss', name: '토스증권 Open API', officialApi: true, status: 'active', exposure: 'owner',
    dataAccessScope: 'personal', redistributionAllowed: 'unverified', caching: 'unverified', attribution: 'unverified',
    rateLimit: '그룹별 초당 한도 (MARKET_INDICATOR_CHART 5회 등)', termsRef: 'https://home.tossinvest.com/ko/terms/v2?id=752',
    note: '약관 페이지 JS 렌더링으로 미확인 → 소유자 전용 유지' },
  { provider: 'gold-api', name: 'gold-api.com (금·은 현물)', officialApi: false, status: 'active', exposure: 'members',
    dataAccessScope: 'commercial-permitted', redistributionAllowed: 'not-stated', caching: 'not-stated', attribution: '불필요(권장)',
    rateLimit: '실시간 가격 초당 6회, 30초 갱신', termsRef: 'https://gold-api.com/terms',
    note: '2026-12-18 확인. 상업 이용 허용(제9조), 키 불필요. 정확성 무보증 → 참고용. FINANCE_REFERENCE_METALS=1 일 때만 호출' },
  { provider: 'upbit', name: '업비트 Open API (시세)', officialApi: true, status: 'active', exposure: 'owner',
    dataAccessScope: 'unverified', redistributionAllowed: 'unverified', caching: 'unverified', attribution: 'unverified',
    rateLimit: 'ticker 그룹 초당 10회(IP), Origin 헤더 요청은 10초당 1회', termsRef: 'https://www.upbit.com/open_api_agreement',
    note: '약관 본문 JS 렌더링으로 미확인 → 소유자 전용. 서버 호출만 사용. FINANCE_REFERENCE_CRYPTO=1 일 때만 호출' },
  { provider: 'hyperliquid', name: 'Hyperliquid info API (HIP-3 xyz)', officialApi: true, status: 'active', exposure: 'owner',
    dataAccessScope: 'unverified', redistributionAllowed: 'unverified', caching: 'unverified', attribution: 'unverified',
    rateLimit: 'IP당 분당 가중치 1200 (metaAndAssetCtxs 20)', termsRef: 'https://app.hyperliquid.xyz/terms',
    note: '약관 미확인 → 소유자 전용. 장외 참고가격 전용: 체결·평가·신호에 사용 금지. FINANCE_REFERENCE_OFFHOURS=1 일 때만 호출' },
  { provider: 'exchangerate-api', name: 'ExchangeRate-API (open.er-api.com)', officialApi: false, status: 'rejected', exposure: 'none',
    dataAccessScope: 'end-use-only', redistributionAllowed: false, caching: 'allowed', attribution: '"Rates By Exchange Rate API" 링크 필수',
    rateLimit: '일 1회 갱신, 429 시 20분 차단', termsRef: 'https://www.exchangerate-api.com/terms',
    note: '2026-12-18 검토: 재배포 불허, 출처 링크 의무, 일 1회 갱신이라 Frankfurter(ECB) 대비 이점 없음 → 보조 공급처 미채택' },
  // Reviewed candidates. None is called in production.
  { provider: 'naver-stock', name: '네이버 증권 (내부 API)', officialApi: false, status: 'rejected', exposure: 'none',
    dataAccessScope: 'unverified', redistributionAllowed: 'unverified', caching: 'unverified', attribution: '—',
    rateLimit: 'not-published', termsRef: 'https://github.com/dd3ok/naverstock-api-skill',
    note: '미문서화 내부 엔드포인트. 제3자 카탈로그 기준 robots.txt Disallow: / (네이버 원문 미확인)' },
  { provider: 'data-go-kr-fsc-market', name: '공공데이터포털 금융위원회 지수·주식시세·상장종목', officialApi: true, status: 'candidate', exposure: 'none',
    dataAccessScope: 'kogl-type-4', redistributionAllowed: false, caching: 'not-stated', attribution: '출처표시',
    rateLimit: 'unverified', termsRef: 'https://www.data.go.kr/data/15094807/openapi.do',
    note: '원천 KRX, 공공누리 제4유형: 제3자 무단 제공·재배포 금지, D+1 13시 이후 갱신' },
  { provider: 'data-go-kr-fsc-dividend', name: '공공데이터포털 금융위원회 주식배당정보', officialApi: true, status: 'candidate', exposure: 'none',
    dataAccessScope: 'kogl-type-2', redistributionAllowed: 'non-commercial', caching: 'not-stated', attribution: '출처표시',
    rateLimit: 'unverified', termsRef: 'https://www.data.go.kr/data/15043284/openapi.do',
    note: '공공누리 제2유형 (출처표시·상업적 이용금지), 상업 이용은 예탁결제원 계약' },
  { provider: 'data-go-kr-fsc-financials', name: '공공데이터포털 금융위원회 기업재무정보', officialApi: true, status: 'candidate', exposure: 'none',
    dataAccessScope: 'open', redistributionAllowed: true, caching: 'not-stated', attribution: 'not-stated',
    rateLimit: 'unverified', termsRef: 'https://www.data.go.kr/data/15043459/openapi.do',
    note: '이용허락범위 제한 없음. OPEN DART 재무와 중복' },
  { provider: 'krx-data-marketplace', name: 'KRX 정보데이터시스템 (data.krx.co.kr)', officialApi: false, status: 'rejected', exposure: 'none',
    dataAccessScope: 'paid-license', redistributionAllowed: false, caching: 'not-stated', attribution: '—',
    rateLimit: '—', termsRef: 'https://data.krx.co.kr/contents/MDC/INFO/informationController/MDCINFO003.cmd',
    note: '제10조② 자동화 수단 무단 수집·복제·배포 금지. 투자자별·외국인보유·공매도는 유료 마켓데이터 상품' },
  { provider: 'hankyung-consensus', name: '한경 컨센서스', officialApi: false, status: 'rejected', exposure: 'none',
    dataAccessScope: 'unverified', redistributionAllowed: false, caching: '—', attribution: '—',
    rateLimit: '—', termsRef: 'https://consensus.hankyung.com/robots.txt', note: 'robots.txt Disallow: /, 보고서 무단 전재 금지 문구' },
  { provider: 'seibro', name: 'SEIBro (예탁결제원)', officialApi: 'unverified', status: 'candidate', exposure: 'none',
    dataAccessScope: 'unverified', redistributionAllowed: 'unverified', caching: 'unverified', attribution: 'unverified',
    rateLimit: 'unverified', termsRef: 'https://seibro.or.kr', note: 'JS 렌더링으로 미확인. 공공데이터포털 예탁결제원 API(공공누리 제2유형)로 일부 제공' },
  { provider: 'fnguide', name: 'FnGuide', officialApi: 'unverified', status: 'candidate', exposure: 'none',
    dataAccessScope: 'unverified', redistributionAllowed: 'unverified', caching: 'unverified', attribution: 'unverified',
    rateLimit: 'unverified', termsRef: 'https://comp.fnguide.com', note: '접속 실패(ECONNRESET)로 미확인. 일반적으로 유료 계약 데이터' },
]

// A provider is flagged when members can see its data but the terms do not clearly allow showing it to others.
export function accessReview(rows = providerAccess) {
  return rows.map(row => ({ ...row,
    mismatch: row.exposure === 'members' && row.redistributionAllowed !== true }))
}

export function accessSnapshot() {
  const rows = accessReview()
  return { termsCheckedAt, providers: rows, flagged: rows.filter(row => row.mismatch).map(row => row.provider) }
}
