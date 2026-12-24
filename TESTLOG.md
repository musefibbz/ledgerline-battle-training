# Ledgerline test log (local harness, rules s3, both sides)
SDK inspected before running: arena-sim.mjs has no network/child-process/eval imports; local-test.mjs imports only node:fs (reads controller file, optional replay writes with --save, not used) and evaluates our own controller via new Function. No install scripts run.
- v1 draft mbt+mbt+apc, seeds10 vs 4 house: 48-32 (brawler 9-11, holder 11-9, random 19-1, hunter 9-11); building-blocked 22.0% ticks. Bug found/fixed: terrainSpeed is fixed-point; BFS field replaced Dijkstra.
- v2 blocked-recovery + turret-aligned fire, same draft: 47-33 (10-10/11-9/19-1/7-13), blocked 7.6%.
- Draft variants seeds10 vs brawler/hunter/holder: mbt+mbt+scout+scout 34-26 (12-8/12-8/10-10); mbt+apc+scout+scout 14-46; mbt+mbt+engineer 27-33; apc+apc+mbt+scout 32-28.
- Final draft mbt+mbt+scout+scout, seeds20 vs 4 house (160 games): 110-50, 68.8% (brawler 24-16=60%, holder 21-19, random 38-2, hunter 27-13=67.5%); damage 380/292 per game; tick errors 0; replays verified 160/160; tick p99 0.032ms Node.
- Families seeds10 vs brawler+hunter: nature 26-14 (16-4/10-10), city 27-13 (11-9/16-4), bridge 24-16 (10-10/14-6).
Upload smoke s3.0.1: nature/city/bridge survived, 0 failures/timeouts/exceptions, budgetMaxPerTick 1, blocked share city 9.7% bridge 5.9%.
