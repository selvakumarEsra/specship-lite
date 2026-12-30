# A complete spec — copy its shape

This spec lints with 0 errors and a depth score of 100. When you are unsure how
to write a section, find the same section here and write yours the same way.

What to notice:

- **Every rule has numbers or names.** R1 gives the two limits. R5 names the three error codes.
- **Every input has a domain.** `amount` has its lowest and highest value.
- **Both limits of `amount` appear in the examples and criteria**: 0.01 and 50000.00, and one step outside each (0.00 and 50000.01).
- **Every criterion ends with the rules it checks**, and every rule is checked by a criterion.
- **Half the examples are refusals.** Each names the exact error code and says the balances do not change.
- **Each property takes its input bounds from `## Data`.** None is invented.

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
- R1: The amount is from 0.01 to 50000.00 EUR, with 2 decimal places.
- R2: Both accounts belong to the signed-in customer, are open, and are two different accounts.
- R3: The source balance after the transfer is 0.00 or more. A transfer never creates an overdraft.
- R4: The source is debited and the destination is credited by the same amount, in one step.
- R5: A refused transfer changes no balance and returns one error code: `AMOUNT_OUT_OF_RANGE`, `ACCOUNT_NOT_ALLOWED` or `INSUFFICIENT_FUNDS`.
- R6: A transfer sent again with the same request id within 24 hours moves the money once and returns the first result.

## Data
- amount: decimal; 0.01..50000.00; 2 dp; EUR
- sourceAccount: id; an open account of the customer
- destinationAccount: id; an open account of the customer, not the source
- requestId: id; chosen by the client, one per transfer attempt

## Examples
- E1 (R1, R4): given a source of 100.00 and a destination of 5.00; when the customer transfers 0.01; then the source is 99.99 and the destination is 5.01
- E2 (R1, R3): given a source of 50000.00; when the customer transfers 50000.00; then the source is 0.00
- E3 (R1, R5): given a source of 100.00; when the customer transfers 0.00, or 50000.01; then the transfer is refused with `AMOUNT_OUT_OF_RANGE` and the source is still 100.00
- E4 (R3, R5): given a source of 10.00; when the customer transfers 10.01; then the transfer is refused with `INSUFFICIENT_FUNDS` and both balances are unchanged
- E5 (R2, R5): given a destination account that belongs to another customer; when the customer transfers 10.00 to it; then the transfer is refused with `ACCOUNT_NOT_ALLOWED`
- E6 (R6): given a transfer of 25.00 with request id `req-1` that succeeded; when the same request is sent again 1 hour later; then the source has been debited 25.00 in total and the first result is returned

implementations:
  - src/pay/transfer.ts:transfer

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

## Properties
<!-- id: REQ-PAY-014.P1 -->
- For every accepted transfer, the sum of the two balances is the same before and after.
  kind: conservation
  target: new:src/pay/transfer.ts:transfer
  inputs: amount 0.01..50000.00 at 2 dp; source balance 0.00..1000000.00; destination balance 0.00..1000000.00
  oracle: sourceAfter + destinationAfter == sourceBefore + destinationBefore
  covers: A1, A5
  tags: business
<!-- id: REQ-PAY-014.P2 -->
- For every transfer, accepted or refused, the source balance afterwards is 0.00 or more.
  kind: invariant
  target: new:src/pay/transfer.ts:transfer
  inputs: amount -100.00..100000.00 at 2 dp; source balance 0.00..1000000.00
  oracle: sourceAfter >= 0
  covers: A3
  tags: business
<!-- id: REQ-PAY-014.P3 -->
- For every amount outside 0.01..50000.00, the transfer is refused with AMOUNT_OUT_OF_RANGE and no balance changes.
  kind: total
  target: new:src/pay/transfer.ts:transfer
  inputs: amount -1000000.00..0.00 or 50000.01..1000000.00 at 2 dp; source balance 0.00..1000000.00
  oracle: result.error == 'AMOUNT_OUT_OF_RANGE' && sourceAfter == sourceBefore && destinationAfter == destinationBefore
  covers: A2
<!-- id: REQ-PAY-014.P4 -->
- For every accepted transfer sent a second time with the same request id, the balances after the second send equal the balances after the first.
  kind: idempotence
  target: new:src/pay/transfer.ts:transfer
  inputs: amount 0.01..50000.00 at 2 dp; source balance 50000.00..1000000.00; repeats 2..5
  oracle: balances after send N == balances after send 1
  covers: A6
  tags: business
```
