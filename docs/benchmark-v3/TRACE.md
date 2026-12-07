# Authoring Benchmark v3 traceability

| REQ id | milestone-task | files (path) | tests (test id) | status |
|---|---|---|---|---|
| REQ-B1 | M1-T0, M1-F2 | M1-REPORT.md | Draft #113 base and head readback | met |
| REQ-B2 | M1-T3 | apps/api/src/benchmark-v3/archive.ts, apps/api/prisma/migrations/20261220000200_v3_archive_existing/ | REQ-B2 archives both parent types once, preserves stored task data, and blocks archive writes | met |
| REQ-B3 | M5 | REMOVED.md | — | not started |
| REQ-B4 | M1-T1 | SNAPSHOT-BASE/ | REQ-B4 snapshot capture and route regeneration | met |
| REQ-B5 | M1-T2 | TRACE.md, QUESTIONS.md, REMOVED.md, CORE-PATHS.txt | M1-T2 tracked file and path check | met |
| REQ-G1 | M1-T6, M5, M6 | apps/api/test/benchmark-v3-contracts.test.ts | REQ-I2 REQ-G1 validates fixture shapes and declared ordering for %s | partial |
| REQ-G3 | M1-T7 | CORE-PATHS.txt, apps/api/test/benchmark-v3-core.test.ts | REQ-G3 checks every configured core directory; REQ-G3 reports a term with its file and line | met |
| REQ-G4 | M6 | — | — | not started |
| REQ-G5 | M5, M6 | — | — | not started |
| REQ-R1 | M5 | — | — | not started |
| REQ-R2 | M1-T6, M5 | — | — | not started |
| REQ-R5 | M5 | — | — | not started |
| REQ-R6 | M5 | — | — | not started |
| REQ-T1 | M1-T6, M5-T1, M5-T4 | apps/api/test/benchmark-v3-contracts.test.ts | REQ-I2 matches Studio’s negative schema pointers and keywords | partial |
| REQ-T2 | M1-T6, M5-T4 | apps/api/test/benchmark-v3-contracts.test.ts | REQ-I2 matches Studio’s negative schema pointers and keywords | partial |
| REQ-T3 | M1-T6, M3-T3, M5-T4 | apps/api/test/benchmark-v3-contracts.test.ts | REQ-I2 REQ-T1 REQ-T2 REQ-T3 REQ-P2 REQ-E5 accepts the Draft 2020-12 shared schemas | partial |
| REQ-E5 | M1-T6, M2-T10, M3-T7, M4-T5, M5-T2, M5-T8 | apps/api/test/benchmark-v3-contracts.test.ts | REQ-I2 REQ-T1 REQ-T2 REQ-T3 REQ-P2 REQ-E5 accepts the Draft 2020-12 shared schemas | partial |
| REQ-P2 | M1-T6 | apps/api/test/benchmark-v3-contracts.test.ts | REQ-I2 REQ-G1 validates fixture shapes and declared ordering for %s | met |
| REQ-V6 | M5 | — | — | not started |
| REQ-I1 | M1-T8, M2-T10, M4-T5, M5-T4, M5-T5, M5-T8, M5-T11 | SNAPSHOT-BASE/routes.json | Studio REQ-I3 client parity for 13 Authoring routes | partial |
| REQ-I2 | M1-T6 | apps/api/test/benchmark-v3-contracts.test.ts | REQ-I2 vendored contracts match the exact Studio receipt; REQ-I2 matches Studio’s negative schema pointers and keywords | met |
| REQ-I3 | M1-T1, M1-T8, M4-T5, M5-T8 | SNAPSHOT-BASE/routes.json | REQ-B4 route capture; Studio REQ-I3 client parity with approved A-2/E-1 exception | partial |
| REQ-I4 | M1-T3, M2-T6, M5-T2, M5-T3, M5-T5, M5-T11 | apps/api/test/benchmark-v3-archive.test.ts | REQ-B2 archives both parent types once, preserves stored task data, and blocks archive writes | partial |
| REQ-I5 | M3–M6 | — | — | not started |
| REQ-S2 | M5, M6 | — | — | not started |
| REQ-O1 | M1 onward | — | — | not started |
| REQ-O2 | M1 onward | — | — | not started |
| REQ-O3 | M1-T7 | M1-REPORT.md | A-1 tracked filename check | met |
| REQ-O4 | M5 | — | — | not started |
