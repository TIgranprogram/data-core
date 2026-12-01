# C287 moderate (15) — акт владельцу 2026-12-01

SHA: 13710920 (база до cleanup-коммита)

| # | module | decision | title |
|---|---|---|---|
| 1 | `@nestjs/core` | **accept** | @nestjs/core Improperly Neutralizes Special Elements in Output Used by a Downstream Component ('Injection') |
| 2 | `uuid` | **accept** | uuid: Missing buffer bounds check in v3/v5/v6 when buf is provided |
| 3 | `qs` | **accept** | qs has a remotely triggerable DoS: qs.stringify crashes with TypeError on null/undefined entries in comma-format arrays when encodeValuesOnly is set |
| 4 | `qs` | **accept** | qs array-limit bypass via bracket-key comma parsing |
| 5 | `qs` | **accept** | qs: Denial of Service via Attacker Controlled isBuffer |
| 6 | `ip-address` | **accept** | ip-address: Address6.isLinkLocal() recognizes fe80::/64 rather than fe80::/10, allowing SSRF and trust-boundary bypass to on-link hosts |
| 7 | `ip-address` | **accept** | ip-address: no classifier recognizes the NAT64 local-use range 64:ff9b:1::/48, allowing SSRF and trust-boundary bypass |
| 8 | `ip-address` | **accept** | ip-address: isInSubnet() and isHostInSubnet() compare addresses of different families as if they shared an address space, allowing an allowlist check to admit an address outside its range |
| 9 | `ip-address` | **accept** | ip-address: Address6 builds a parse diagnostic proportional to the input with no length bound, allowing a single long string to stall or crash the process |
| 10 | `brace-expansion` | **accept** | brace-expansion: Quadratic-time expansion of the `{a},b}` rewrite causes CPU denial of service |
| 11 | `fast-copy` | **accept** | fast-copy: Stack exhaustion in fast-copy when copying deeply-nested values |
| 12 | `ip-address` | **accept** | ip-address: Address6 matches a zone identifier in quadratic time ahead of its length limit, allowing a single long string to stall the process |
| 13 | `qs` | **accept** | qs : qs.stringify with arrayFormat 'comma' throws an uncaught TypeError on array elements carrying a non-callable own toString (DoS) |
| 14 | `minimatch` | **accept** | minimatch has potential denial of service via globparts amplification |
| 15 | `glob` | **accept** | Glob: AbortSignal cancellation bypass allows post-timeout filesystem traversal |

Critical/high: 0/0. Нужна подпись владельца: accept или fix. `file-type` уже закрывался в 369f9585.