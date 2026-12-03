# Codex → Claude 인계

[공동 규칙](RULES.md)을 먼저 읽는다. 이 문서는 리뷰 요청이며 운영 실행 지시가 아니다.

| 항목 | 값 |
| --- | --- |
| 작업 ID | FD-P0-001 |
| 목적 | 기존 상태 조사와 백업 무결성/복원 범위의 재현 가능한 분리 검증 |
| 구현 담당 | Codex |
| 독립 검증 | Claude Code, 구현 파일 동시 수정 금지 |
| Base SHA | `25a30b20be20dab1faeb505402c0ac01482fafe1` |
| 브랜치 | `audit/phase0-resume-20261203` |
| Worktree | `/tmp/finance-phase0-resume` |
| 수정 파일 | `.gitignore`, `.github/workflows/backup-evidence.yml`, `ops/supabase/verify-backup-evidence.py`, `ops/supabase/test-verify-backup-evidence.py`, `docs/ai-collaboration/{RULES,STATUS,TASKS,HANDOFF,REVIEW,DECISIONS,PHASE0-20261203}.md` |
| 범위 | 읽기 전용 파일 검증·합성 테스트·전용 CI·검증 근거/차이 문서 |
| 변경 금지 | 기존 사용자 worktree/미커밋 파일, PR #38 파일, src/vps-api 실행 코드, 기존 6개 Migration, 운영 DB/서비스/수집기/인증/ARM |
| 완료 조건 | 합성 테스트/무결성/회귀 통과, 해당 Head CI, Claude Critical/High 0, 스레드 0, 사용자 최종 승인 |

## 실행 가능한 오프라인 검증

```sh
python3 -I ops/supabase/test-verify-backup-evidence.py
git diff --check
```

기존 비공개 백업 검증의 인자 형식(원문/개인정보는 출력하지 않음):

```sh
python3 -I ops/supabase/verify-backup-evidence.py /private/backup \
  --restore-status restore-trial/restore-status.json \
  --expected-dump-sha256 RECORDED_64_HEX_DIGEST
```

`exit 0`은 체크섬·필수 파일·역할 안정성 검사가 성공했다는 뜻이다. DB 접속/실제 restore/Auth 복구/운영 승인 성공이 아니다. 과거 영수증은 `_REPORTED`로 구분하고, 인증된 독립 증거로 취급하지 않는다. 외부 dump 체크섬도 명시한 digest와의 일치일 뿐 백업 전체/영수증의 서명이나 출처 인증이 아니다.

영수증의 선택 `dumpSha256`이 실제 dump digest와 같을 때만 `receiptBoundToDump=true`다. 다른 dump digest는 실패한다. 기존 영수증처럼 이 필드가 없으면 다른 백업의 영수증일 수도 있으므로 결합 상태와 종합 `restoreEvidence.status`는 UNVERIFIED이며, 전체 PASS 주장도 승격하지 않는다. 과거 FAIL/제한 복원 주장은 `_REPORTED`로만 보존한다. 바인딩이 있어도 새 restore나 서명 검증은 아니다. `restoreEvidence.status=PARTIAL`은 바인딩된 영수증의 제한 복원 비교가 충족됐다는 의미로, 전체 플랫폼 판정과 별개다.

`vaultExcluded` 한 필드를 독립적으로 성공 판정에 사용하지 않는다. receiptBoundToDump와 종합 status/검증 범위를 함께 읽는다. 실패 출력은 파일·권한·형식·영수증을 포함한 검증 실패이며 dump 데이터 손상만을 의미하지 않는다.

## Claude 검토 요청

`git diff origin/main` 및 새 파일을 직접 읽고 민감정보 없이 검토한다. 구현을 수정하거나 원격/운영 접근을 하지 않는다. 실패/위험이 있으면 severity·파일/줄·재현 조건·사용자 영향·수정 권고를 보고한다. Critical/High가 없다는 결론과 실행하지 못한 검증도 명시한다.

특히 체크섬 누락/중복/경로 탈출/심볼릭 링크/FIFO/권한/역할 변경, 제한 복원과 전체 복원의 오판정, 비공개 정보 출력, 큰 파일 메모리 사용, 테스트의 실제 검증 의미, PR #38과의 중복 여부를 검토한다. [REVIEW](REVIEW.md)에 실제 결과를 기록한다.

다음 담당자는 원격 main과 #38 Head를 다시 확인한다. PR 설명의 과거 CI gap이나 transient RPC grant 창 설명은 최신 코드와 다를 수 있다. 운영 적용 승인·최신 카탈로그·JWT·Vault 전체 복원·별도 Security Review는 이 인계로 충족되지 않는다.
