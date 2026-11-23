# Drain under load, rolling mode, 2026-11-23

AB7-T10, written by `loadtest/scripts/run-drain-exercise.ps1 -Mode rolling` at commit `f83cd8aaf`.

**Result: PASS: no failed request.**

## Hardware

- CPU: AMD Ryzen 9 9950X3D 16-Core Processor           (32 logical processors)
- Memory: 61.6 GB
- OS: Microsoft Windows 10.0.26200 

## Method

- Check LOADTEST_ACK, the loadtest database name and seed.ps1's seed-info.json.
- Start two supervisors: node 1 on 0.0.0.0:7900 (control 7901), node 2 on 0.0.0.0:7910 (control 7911).
- Start nginx-loadtest (compose profile 'drain') on port 7990 over both nodes.
- Run k6 crud_read.js and mutating_write.js together for 300 s against nginx.
- At 30 s: mark node 1 down in nginx and reload, POST /stop to node 1, wait for its supervisor to exit, start it again, wait until ready, put it back in nginx and reload.
- Then the same for node 2.
- Wait for both k6 runs; fail (exit 1) if either reports http_req_failed above 0.
- Stop both supervisors and nginx; write docs/evidence/drain-<date>-rolling.md.

## Requests

| Scenario | Requests | Failed | Failed rate |
|---|---|---|---|
| crud_read | 204636 | 0 | 0 |
| mutating_write | 58325 | 0 | 0 |

## Timeline

- 05:32:59 load starts: crud_read + mutating_write for 300 s against http://host.docker.internal:7990
- 05:33:31 node on 7900 marked down in nginx; POST /stop to it
- 05:33:41 node on 7900 drained and stopped; starting it again
- 05:33:48 node on 7900 ready and back in nginx
- 05:33:50 node on 7910 marked down in nginx; POST /stop to it
- 05:34:00 node on 7910 drained and stopped; starting it again
- 05:34:07 node on 7910 ready and back in nginx
- 05:38:00 load ends
