# Failover drills, 2026-12-20

AB2-T10, written by the `failover-drill` workflow (run 50620579758) at commit `d6981498f`, on a
throwaway rig built on a GitHub `ubuntu-24.04` runner: three PostgreSQL 16 members under Patroni
3.3 with etcd in synchronous mode, two HAProxy services (`haproxy-a`, `haproxy-b`) sharing the write
port, and a Redis master, a replica and three sentinels.

**Result: PASS: all three scenarios.**

| Scenario | Fault | Writes recovered after | Acknowledged writes lost | Primaries after |
|---|---|---|---|---|
| leader | Patroni `POST /failover` to the synchronous replica | 54 ms | 0 of 98 | 1 |
| router | `systemctl stop haproxy-a` | 0 ms (the other router took the connections) | 0 of 98 | 1 |
| redis | `SENTINEL FAILOVER attome` | 0 ms | 17 of 99, recorded | 1, 8.5 s after the switch |

Redis loses the writes the old master took before the sentinels told it to follow the new one;
Redis holds only cache and coordination state that Postgres rebuilds, so the drill records them and
does not fail on them (owner decision, 2026-12-20; see [recovery drills](../drills.md)).

The three signed reports are `failover-drill-evidence-2026-12-20-{leader,router,redis}.json`. Each
was verified in the run with `attome drill verify` against the run's own drill key, made for the
run and not kept: their signatures show they were not edited since, not who ran them.
