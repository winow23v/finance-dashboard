-- Rehearsal on a THROWAWAY local PostgreSQL only (never production): stub roles + all finance migrations first, then this file.
-- Expected: standalone/linked entries saved; other-member, wrong-kind, future, empty, over-length, partial-stock refused; trades untouched.
\set ON_ERROR_STOP 0
insert into auth.users(id,email) values ('00000000-0000-4000-8000-000000000002','a@x'),('00000000-0000-4000-8000-000000000003','b@x');
insert into public.finance_members(user_id,email,status) values ('00000000-0000-4000-8000-000000000002','a@x','approved'),('00000000-0000-4000-8000-000000000003','b@x','approved');
select public.finance_portfolio_read('00000000-0000-4000-8000-000000000002') is not null as opened;
select public.finance_portfolio_topup('00000000-0000-4000-8000-000000000002', (select id from public.finance_portfolio_accounts where user_id='00000000-0000-4000-8000-000000000002' and kind='paper'), gen_random_uuid(), 1000000) is not null as topped;
select public.finance_portfolio_trade('00000000-0000-4000-8000-000000000002', (select id from public.finance_portfolio_accounts where user_id='00000000-0000-4000-8000-000000000002' and kind='paper'), 'create', null, null, gen_random_uuid(),
 jsonb_build_object('market','KR','exchange','XKRX','symbol','005930','name','삼성전자','side','buy','date',(now() at time zone 'Asia/Seoul')::date,'quantity',1,'price',1000,'currency','KRW'))->'error' as trade_err;
set role service_role;
\set a '\'00000000-0000-4000-8000-000000000002\''
\set b '\'00000000-0000-4000-8000-000000000003\''
select 'create standalone', public.finance_journal_save(:a,'create',null,null,'11111111-1111-4111-8111-111111111111','{"accountKind":"real","title":"한 줄","tags":["a","b"]}');
select 'repeat same req, other content (expect REQUEST_CHANGED)', public.finance_journal_save(:a,'create',null,null,'11111111-1111-4111-8111-111111111111','{"accountKind":"real","title":"다른"}')->>'error';
select 'empty', public.finance_journal_save(:a,'create',null,null,gen_random_uuid(),'{"accountKind":"real","title":"  "}');
select 'future', public.finance_journal_save(:a,'create',null,null,gen_random_uuid(),'{"accountKind":"real","title":"x","basisDate":"2999-01-01"}');
select 'badkind', public.finance_journal_save(:a,'create',null,null,gen_random_uuid(),'{"accountKind":"x","title":"x"}');
select 'num text', public.finance_journal_save(:a,'create',null,null,gen_random_uuid(),'{"accountKind":"real","title":5}');
select 'toolong', public.finance_journal_save(:a,'create',null,null,gen_random_uuid(),jsonb_build_object('accountKind','real','note',repeat('x',2001)));
select 'partial stock', public.finance_journal_save(:a,'create',null,null,gen_random_uuid(),'{"accountKind":"real","title":"x","symbol":"AAPL"}');
select 'tags 9', public.finance_journal_save(:a,'create',null,null,gen_random_uuid(),'{"accountKind":"real","title":"x","tags":["1","2","3","4","5","6","7","8","9"]}');
-- trade link
select 'own link', public.finance_journal_save(:a,'create',null,null,'22222222-2222-4222-8222-222222222222',
  jsonb_build_object('accountKind','paper','reason','이유','symbol','FAKE','market','US','exchange','XNAS','tradeId',(select id from public.finance_portfolio_transactions limit 1)))->'entry'-'id' ;
select 'wrong kind', public.finance_journal_save(:a,'create',null,null,gen_random_uuid(), jsonb_build_object('accountKind','real','reason','r','tradeId',(select id from public.finance_portfolio_transactions limit 1)));
select 'other member', public.finance_journal_save(:b,'create',null,null,gen_random_uuid(), jsonb_build_object('accountKind','paper','reason','r','tradeId',(select id from public.finance_portfolio_transactions limit 1)));
select 'challenge kind w/ portfolio trade', public.finance_journal_save(:a,'create',null,null,gen_random_uuid(), jsonb_build_object('accountKind','challenge','reason','r','tradeId',(select id from public.finance_portfolio_transactions limit 1)));
-- update / delete / isolation
select 'update ok', public.finance_journal_save(:a,'update',(select id from public.finance_journal_entries where title='한 줄'),1,null,'{"accountKind":"real","title":"수정","review":"복기"}')->'entry'->>'revision';
select 'update stale', public.finance_journal_save(:a,'update',(select id from public.finance_journal_entries where title='수정'),1,null,'{"accountKind":"real","title":"z"}');
select 'update other member', public.finance_journal_save(:b,'update',(select id from public.finance_journal_entries where title='수정'),2,null,'{"accountKind":"real","title":"hack"}');
select 'delete other member', public.finance_journal_delete(:b,(select id from public.finance_journal_entries where title='수정'),2);
select 'list b', public.finance_journal_list(:b)->'total';
select 'list a', public.finance_journal_list(:a)->'total';
select 'search 복기', public.finance_journal_list(:a,'{"q":"복기"}')->'total';
select 'search %', public.finance_journal_list(:a,'{"q":"%"}')->'total';
select 'tag', public.finance_journal_list(:a,'{"tag":"a"}')->'total', public.finance_journal_list(:a,'{"accountKind":"paper"}')->'total', public.finance_journal_list(:a,'{"symbol":"005930"}')->'total';
select 'delete', public.finance_journal_delete(:a,(select id from public.finance_journal_entries where title='수정'),2);
select 'delete again', public.finance_journal_delete(:a,(select id from public.finance_journal_entries where title='수정'),2);
select 'recreate same req after delete', public.finance_journal_save(:a,'create',null,null,'11111111-1111-4111-8111-111111111111','{"accountKind":"real","title":"x"}');
select 'list a after', public.finance_journal_list(:a)->'total';
select 'trade untouched', count(*) from public.finance_portfolio_transactions;
