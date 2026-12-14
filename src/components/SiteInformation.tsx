export const informationPages = {
  about: '서비스 소개',
  sources: '데이터 출처·이용안내',
  privacy: '개인정보처리방침',
  contact: '문의',
}

export type InformationPage = keyof typeof informationPages

function DataSources() {
  return <>
    <h2>날짜와 시각 읽는 법</h2>
    <dl className="source-timing">
      <div><dt>관측일·관측월</dt><dd>통계나 환율이 나타내는 날짜 또는 기간입니다.</dd></div>
      <div><dt>공표일</dt><dd>제공기관이 값을 발표한 날짜입니다. 확인된 경우에 표시합니다.</dd></div>
      <div><dt>수집 시각</dt><dd>대시보드 서버가 공급자에서 그 값을 가져온 시각입니다. 캐시된 응답은 원래 수집 시각을 유지합니다.</dd></div>
    </dl>
    <div className="source-list">
      <section>
        <h2>환율 · 유럽중앙은행 (ECB)</h2>
        <p><strong>정기 공표</strong> · ECB 영업일마다 공표하는 일별 기준환율을 Frankfurter v2에서 가져옵니다. ECB는 보통 중부유럽 시각 16시쯤 갱신하며 TARGET 휴무일에는 공표가 없습니다.</p>
        <p>교차환율은 같은 관측일의 ECB 값을 사용합니다. 화면은 선택에 따라 엔화 100엔 기준으로 환산합니다. 기준환율은 참고용이며 실시간 매매 호가로 사용할 수 없습니다.</p>
        <p className="source-names">출처: 유럽중앙은행(ECB) 기준환율 · Frankfurter v2</p>
      </section>
      <section>
        <h2>한국 경제지표 · 한국은행 ECOS</h2>
        <p><strong>정기 공표 통계</strong> · 한국은행 기준금리는 일별 관측값을, 국가데이터처 소비자물가지수와 실업률은 월별 관측값을 표시합니다. 기준금리 변경과 월별 통계 발표 일정은 각 기관을 따릅니다.</p>
        <p>차트는 공표 관측값을 표시합니다. CPI 전년 동월 대비는 비교할 관측값이 있을 때 표시합니다.</p>
        <p className="source-names">출처: 한국은행 ECOS · 한국은행 기준금리 · 국가통계포털 KOSIS</p>
      </section>
      <section>
        <h2>기업 공시·재무 · OPEN DART</h2>
        <p><strong>공시 접수 기준</strong> · 금융감독원의 국내 기업 공시·재무정보를 기업 조회 시 요청합니다. 새 자료와 정정 내역은 금융감독원의 공개 시점을 따릅니다.</p>
        <p>공시일과 회계기간을 구분해 읽고, 재무 수치와 정정 내용은 원문을 확인하세요.</p>
        <p className="source-names">출처: 금융감독원 OPEN DART</p>
      </section>
      <section>
        <h2>시장 가격과 등락 · KRX 및 Yahoo Finance</h2>
        <p>국내 시장과 종목의 정규장 시세는 KRX 자료를 사용합니다. 미국 시장은 Yahoo Finance의 일봉을 사용합니다. 최근 종가와 지수는 비조정 값이며 미국 종목의 기술적 분석과 OHLCV 표는 배당·분할 조정 가격을 사용합니다.</p>
        <p>국내 시세·지수·등락 분포 화면은 한국거래소 통계정보(KRX OPEN API)를 사용한 결과입니다.</p>
        <p className="source-names">출처: KRX 정보데이터시스템 · Yahoo Finance</p>
      </section>
      <section>
        <h2>미국 거시경제 지표 · FRED</h2>
        <p><strong>승인 회원 전용</strong> · 세인트루이스 연방준비은행 FRED를 통해 제공하는 지표는 원 제공기관과 지표의 정보는 FRED에서 확인할 수 있습니다. 지표별 갱신 주기가 다릅니다.</p>
        <p lang="en">This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.</p>
        <p>FRED 연동 기능을 이용하면 FRED API 이용약관의 적용에 동의하게 됩니다.</p>
        <p className="source-names">출처: 세인트루이스 연방준비은행 FRED</p>
      </section>
    </div>
  </>
}

export function SiteInformation({ page }: { page: InformationPage }) {
  return <div className="site-information">
    {page === 'about' && <>
      <p>Finance Dashboard는 개인 투자자가 매일 보는 숫자를 한 화면에 모은 개인용 대시보드입니다. 국내외 지수와 종목, 환율, 경제지표, 기업 공시를 확인하고 관심종목과 포트폴리오를 기록할 수 있습니다.</p>
      <p>Google 로그인 후 운영자가 승인한 계정만 금융 데이터를 볼 수 있습니다. 화면의 숫자는 공급자 자료 그대로이며, 자료가 없으면 추정하지 않고 ‘미제공’ 또는 ‘계산 불가’로 표시합니다.</p>
      <p>투자 참고용 정보이며 매매 권유가 아닙니다. 시세는 지연되거나 공급자 사정으로 다를 수 있습니다.</p>
    </>}
    {page === 'sources' && <DataSources />}
    {page === 'privacy' && <>
      <p>회원 인증은 Google과 Supabase Auth를 사용합니다. 가입 및 접근 권한 관리를 위해 계정 식별자, 이메일, 승인 상태와 처리 기록을 Supabase에 저장합니다. 관리자는 승인 처리를 위해 계정 목록을 볼 수 있습니다.</p>
      <p>관심종목 목록은 계정 데이터베이스(Supabase)에 계정별로 동기화되어 같은 계정의 다른 기기에서도 확인할 수 있습니다.</p>
      <p>포트폴리오 거래 기록(실전·모의), 관심종목 메모, 화면 설정과 로그인 세션은 현재 이 브라우저에 계정별로 저장되며 서버로 보내지 않습니다. 브라우저 데이터를 지우면 함께 삭제됩니다. 관심종목 메모는 설정 화면의 백업으로 파일에 내보낼 수 있습니다.</p>
      <p>API는 과도한 요청을 제한하기 위해 요청 IP를 메모리의 요청 카운터에 사용합니다. API 접속 정보는 서버 접근 로그에 기록될 수 있습니다. 계정 관련 요청은 운영자에게 직접 연락해 주세요.</p>
      <p>이용 통계(Google Analytics)는 로그인한 회원이 동의한 경우에만 켜집니다. 처음 로그인하면 한 번 묻고, 동의하지 않아도 모든 기능을 그대로 이용할 수 있습니다. 선택(동의 여부), 선택 시각, 안내문 버전은 계정 식별자와 함께 Supabase에 저장하고 변경 이력을 남깁니다.</p>
      <p>수집 목적은 이용 현황 파악과 화면 개선이며, 화면 종류·시장 구분·사용한 기능 종류와 Google이 함께 처리하는 접속 환경 정보를 보냅니다. 계정 식별자, 이름, 이메일, 종목코드, 검색어, 관심종목, 거래 내역, 자산 금액은 보내지 않고 광고 기능은 사용하지 않습니다. 설정의 ‘개인정보 및 데이터 수집’에서 언제든 바꿀 수 있고, 끄거나 로그아웃하면 수집을 멈추고 이 사이트의 통계 쿠키를 지웁니다. 운영자 계정에도 같은 방식이 적용됩니다.</p>
    </>}
    {page === 'contact' && <>
      <p>이 대시보드는 운영자가 개인적으로 사용하는 비공개 서비스로, 공개 문의 창구를 두지 않습니다.</p>
      <p>승인된 이용자는 운영자에게 직접 연락해 주세요. 연락할 때 API 키, 비밀번호, 계좌 정보는 보내지 마세요.</p>
    </>}
  </div>
}
