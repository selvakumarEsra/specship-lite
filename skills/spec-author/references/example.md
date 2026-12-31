# A complete spec — copy its shape

This spec lints with 0 errors and a depth score of 100. When you are unsure how
to write a section, find the same section here and write yours the same way.

What to notice:

- **Every rule has numbers or names, and states one thing.** R1 gives the two limits and its one error code. Each of the three error codes has a rule of its own (R1, R2, R3); no rule bundles several limits.
- **Every input has a domain.** `amount` has its lowest and highest value.
- **Both limits of `amount` appear in the examples and criteria**: 0.01 and 50000.00, and one step outside each (0.00 and 50000.01).
- **Every criterion ends with the rules it checks**, and every rule is checked by a criterion. Each criterion checks one refusal, so each becomes one test. Only A7 names two codes, because it checks which one wins.
- **Half the examples are refusals.** Each names the exact error code and says the balances do not change.
- **Each property takes its input bounds from `## Data`.** None is invented. The balances have no business maximum, so `## Data` says `min 0.00`; the range in a property is then only a test-generator bound.
- **R7 says which error wins** when a transfer breaks two rules at once. A spec that names two or more error codes always needs this rule.
- **Every rule is reached by a property** that speaks about it: the property covers a criterion citing the rule, and its text holds one of the rule's own values (P3 names `AMOUNT_OUT_OF_RANGE`; P4 names the 24 hours of R6). One broad property does not count for rules it never mentions, and a property that says the code "is one of" several proves none of them: P2, P3 and P5 each name exactly one code. The one exception is named on the `examples only:` line, with the reason.

```markdown
---
id: PAY-DOC
title: Payments
owner: payments-team
priority: high
depth: full
---

<!-- id: PAY-DOC -->
# Payments

Moving money for retail customers in online banking.

Non-goals: transfers to another customer; scheduled transfers; currency conversion.

Test plan: one named test per acceptance criterion and per example, and one
property test per property.

<!-- id: REQ-PAY-014 -->
## A customer MUST be able to move money between two of their own accounts

A signed-in customer moves an amount from one of their accounts to another. The
money leaves the source and arrives at the destination in one step, or nothing
changes.

## Intent
- actor: a signed-in retail customer
- trigger: the customer confirms a transfer between two of their own accounts
- outcome: the amount has left the source account and arrived in the destination account, exactly once
- out of scope: transfers to another customer; scheduled transfers; currency conversion

## Rules
- R1: The amount is from 0.01 to 50000.00 EUR, with 2 decimal places. Any other amount is refused with `AMOUNT_OUT_OF_RANGE`.
- R2: Both accounts belong to the signed-in customer, are open, and are two different accounts. Any other pair is refused with `ACCOUNT_NOT_ALLOWED`.
- R3: The source balance after the transfer is 0.00 or more. A transfer that would leave less is refused with `INSUFFICIENT_FUNDS`.
- R4: The source is debited and the destination is credited by the same amount, in one step.
- R5: A refused transfer changes no balance and returns exactly one error code.
- R6: A transfer sent again with the same request id within 24 hours moves the money once and returns the first result.
- R7: When a transfer breaks more than one rule, the first failing check in the order R2, R1, R3 gives the error code.

## Data
- amount: decimal; 0.01..50000.00; 2 dp; EUR
- sourceAccount: id; an open account of the customer
- destinationAccount: id; an open account of the customer, not the source
- requestId: id; chosen by the client, one per transfer attempt
- sourceBalance: decimal; min 0.00; 2 dp; EUR
- destinationBalance: decimal; min 0.00; 2 dp; EUR

## Examples
- E1 (R1, R4): given a source of 100.00 and a destination of 5.00; when the customer transfers 0.01; then the source is 99.99 and the destination is 5.01
- E2 (R1, R3): given a source of 50000.00; when the customer transfers 50000.00; then the source is 0.00
- E3 (R1, R5): given a source of 100.00; when the customer transfers 0.00, or 50000.01; then the transfer is refused with `AMOUNT_OUT_OF_RANGE` and the source is still 100.00
- E4 (R3, R5): given a source of 10.00; when the customer transfers 10.01; then the transfer is refused with `INSUFFICIENT_FUNDS` and both balances are unchanged
- E5 (R2, R5): given a destination account that belongs to another customer; when the customer transfers 10.00 to it; then the transfer is refused with `ACCOUNT_NOT_ALLOWED`
- E6 (R6): given a transfer of 25.00 with request id `req-1` that succeeded; when the same request is sent again 1 hour later; then the source has been debited 25.00 in total and the first result is returned
- E7 (R7): given a source of 10.00 and a destination that belongs to another customer; when the customer transfers 50000.01 to it; then the transfer is refused with `ACCOUNT_NOT_ALLOWED`, because R2 is checked before R1

implementations:
  - src/pay/transfer.ts:transfer

examples only: R7 — one fixed order of three checks, pinned by A7 and E7

## Acceptance
<!-- id: REQ-PAY-014.A1 -->
- A transfer of 0.01 from a source of 100.00 succeeds, and a transfer of 50000.00 from a source of 50000.00 succeeds and leaves 0.00 (rules: R1, R3)
<!-- id: REQ-PAY-014.A2 -->
- A transfer of 0.00, of 50000.01 or of 10.005 is refused with `AMOUNT_OUT_OF_RANGE` (rules: R1, R5)
<!-- id: REQ-PAY-014.A3 -->
- A transfer of 10.01 from a source of 10.00 is refused with `INSUFFICIENT_FUNDS` (rules: R3, R5)
<!-- id: REQ-PAY-014.A4 -->
- A transfer whose destination is the source account, is a closed account, or belongs to another customer is refused with `ACCOUNT_NOT_ALLOWED` (rules: R2, R5)
<!-- id: REQ-PAY-014.A5 -->
- After an accepted transfer of 25.00 the source is 25.00 lower and the destination is 25.00 higher; after a refused transfer both balances equal their values before it (rules: R4, R5)
<!-- id: REQ-PAY-014.A6 -->
- The same request id sent 2 times within 24 hours debits the source 1 time and returns the first result both times (rules: R6)
<!-- id: REQ-PAY-014.A7 -->
- A transfer of 50000.01 to another customer's account is refused with `ACCOUNT_NOT_ALLOWED`, and a transfer of 50000.01 from a source of 10.00 to an own account is refused with `AMOUNT_OUT_OF_RANGE` (rules: R7)

## Properties
<!-- id: REQ-PAY-014.P1 -->
- For every accepted transfer, the sum of the two balances is the same before and after.
  kind: conservation
  target: new:src/pay/transfer.ts:transfer
  inputs: amount 0.01..50000.00 at 2 dp; sourceBalance 0.00..1000000.00; destinationBalance 0.00..1000000.00
  oracle: sourceAfter + destinationAfter == sourceBefore + destinationBefore
  covers: A1, A5
  tags: business
<!-- id: REQ-PAY-014.P2 -->
- For every transfer, accepted or refused, the source balance afterwards is 0.00 or more; a transfer that would leave less is refused with INSUFFICIENT_FUNDS.
  kind: invariant
  target: new:src/pay/transfer.ts:transfer
  inputs: amount -100.00..100000.00 at 2 dp; sourceBalance 0.00..1000000.00
  oracle: sourceAfter >= 0
  covers: A3
  tags: business
<!-- id: REQ-PAY-014.P3 -->
- For every amount outside 0.01..50000.00, the transfer is refused with AMOUNT_OUT_OF_RANGE and no balance changes.
  kind: total
  target: new:src/pay/transfer.ts:transfer
  inputs: amount -1000000.00..0.00 or 50000.01..1000000.00 at 2 dp; sourceBalance 0.00..1000000.00
  oracle: result.error == 'AMOUNT_OUT_OF_RANGE' && sourceAfter == sourceBefore && destinationAfter == destinationBefore
  covers: A2
<!-- id: REQ-PAY-014.P4 -->
- For every accepted transfer sent a second time with the same request id within 24 hours, the balances after the second send equal the balances after the first.
  kind: idempotence
  target: new:src/pay/transfer.ts:transfer
  inputs: amount 0.01..50000.00 at 2 dp; sourceBalance 50000.00..1000000.00; repeats 2..5
  oracle: balances after send N == balances after send 1
  covers: A6
  tags: business
<!-- id: REQ-PAY-014.P5 -->
- For every transfer whose destination is the source account, a closed account or another customer's account, the transfer is refused with ACCOUNT_NOT_ALLOWED and no balance changes.
  kind: authorization
  target: new:src/pay/transfer.ts:transfer
  inputs: amount 0.01..50000.00 at 2 dp; sourceBalance 0.00..1000000.00; destinationAccount in {the source account, a closed account, another customer's account}
  oracle: result.error == 'ACCOUNT_NOT_ALLOWED' && sourceAfter == sourceBefore && destinationAfter == destinationBefore
  covers: A4
  tags: business
```
