# Known issue: flaky `Two_concurrent_mark_delivered_calls_on_the_same_delivery_only_one_succeeds`

**Status:** open, unfixed, **not caused by RestoPOS M6** (tracked separately; M6 scope unchanged).
**Recorded:** 2026-10-17.

## Test
`Negosio.IntegrationTests.Delivery.DeliveryReceiptConcurrencyTests.Two_concurrent_mark_delivered_calls_on_the_same_delivery_only_one_succeeds`
(`tests/Negosio.IntegrationTests/Delivery/DeliveryReceiptConcurrencyTests.cs`, assertions at ~lines 173-174). It fires two concurrent `POST /api/delivery-receipts/{id}/deliver` calls and expects exactly one `200 OK` and one `409 Conflict`.

## Exact failure (from a full-suite run on branch `resto_pos_m6`)
```
Expected results.Count(r => r.StatusCode == HttpStatusCode.Conflict) to be 1, but found 0 (difference of -1).
   at ...NumericAssertions`2.Be(T expected, String because, Object[] becauseArgs)
   at Negosio.IntegrationTests.Delivery.DeliveryReceiptConcurrencyTests.Two_concurrent_mark_delivered_calls_on_the_same_delivery_only_one_succeeds() in ...DeliveryReceiptConcurrencyTests.cs:line 174
```
The `OK == 1` assertion on the preceding line passed, so one call succeeded and the other returned something other than 409 (status not captured by the assertion message - first thing to log when investigating).

## Reproduction evidence
| Where | Runs | Failures |
|---|---|---|
| Clean `master` @ `6bb8baf` (detached worktree), test class run alone | 12 | **1** (run 8) |
| `resto_pos_m6`, test class run alone | 8 | **1** (run 6) |
| `resto_pos_m6`, full integration suite | 1 | **1** |
| `resto_pos_m6`, this single test looped alone | 20 | 0 |

Same test, same assertion, comparable rate on untouched `master`, and M6 modifies no delivery code (it touches reports, receipt/sale-detail DTOs and the receipt page). Earlier handovers also recorded this test as load-sensitive. It reproduces more often when the rest of its class runs around it.

## Suspected area (hypothesis, not verified)
A race between the two concurrent mark-delivered requests in the delivery status transition: the losing request may be rejected with a status other than 409 (e.g. a different business-rule/validation code, or a concurrency exception mapped differently) when it observes the row after the winner commits. Next step: capture both response status codes and bodies on failure.

## Not in scope here
No fix attempted. Do not mask the test; investigate the response the losing call actually gets.
