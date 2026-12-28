import unittest
import tempfile
import json
from pathlib import Path
from unittest.mock import patch
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import collect  # noqa: E402


class CollectTests(unittest.TestCase):
    def test_titles_follow_renames_without_new_traffic_and_survive_a_restart(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            group = root / "groups" / "g_demo"
            group.mkdir(parents=True)
            (group / "group.yaml").touch()
            info = {"group_id": "g_demo", "title": "Demo", "created_at": "2026-01-01"}
            registry = root / "registry.json"
            registry.write_text(json.dumps({"groups": {"g_demo": info}}), encoding="utf8")
            with patch.multiple(collect, DATA=root, LOG=root / "usage.jsonl",
                                INDEX=root / "state/index.json", SNAPSHOT=root / "ui/snapshot.js"), \
                    patch.object(collect, "export_rows", return_value=[]), \
                    patch.object(collect, "actor_info") as roster:
                roster.return_value = {"a": "Developer"}
                collect.refresh()
                self.assertEqual(collect.previous_members("g_demo"), roster.return_value)
                roster.return_value = {"a": "1号 · 工程师", "b": "2号 · 交接员"}
                collect.refresh()
                self.assertEqual(collect.previous_members("g_demo"), roster.return_value)
                roster.return_value = None
                collect.refresh(force=True)
                self.assertEqual(collect.previous_members("g_demo")["a"], "1号 · 工程师")
                info["created_at"] = "2026-02-01"
                registry.write_text(json.dumps({"groups": {"g_demo": info}}), encoding="utf8")
                collect.refresh(force=True)
                self.assertEqual(collect.previous_members("g_demo"), {})

    def test_duplicate_titles_use_the_same_disambiguation_as_cccc(self):
        actors = [{"id": "a", "title": " Dev  Team "}, {"id": "b", "title": "dev team"},
                  {"id": "c", "title": "  "}]
        self.assertEqual(collect.member_labels(actors), {"a": "Dev Team · a", "b": "dev team · b", "c": "c"})

    def test_ownership_rejects_shared_session_conflicts(self):
        owners = collect.Ownership({})
        g1 = collect.identifier("group", "g_one|t1")
        g2 = collect.identifier("group", "g_two|t2")
        owners.groups[g1] = {"id": "g_one", "name": "One", "members": {}, "rows": []}
        owners.groups[g2] = {"id": "g_two", "name": "Two", "members": {}, "rows": []}

        shared = collect.identifier("session", "shared-session-123456")
        unique = collect.identifier("session", "unique-session-123456")
        owners.bind(shared, g1, "alice", shared)
        owners.bind(shared, g2, "bob", shared)
        owners.bind(unique, g1, "alice", unique)

        self.assertIsNone(owners.resolve("shared-session-123456", None, None))
        resolved = owners.resolve("unique-session-123456", None, None)
        self.assertIsNotNone(resolved)
        self.assertEqual(resolved[:2], [g1, "alice"])

    @patch.object(collect, "actor_info", return_value={})
    def test_summarize_aggregates_tokens_cache_cost_and_plain_body(self, _roster):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            group_dir = root / "groups" / "g_demo"
            receipts = group_dir / "state" / "runtime_sessions" / "codex"
            receipts.mkdir(parents=True)
            (group_dir / "group.yaml").write_text("group_id: g_demo\n", encoding="utf-8")
            (receipts / "dev.json").write_text(
                json.dumps({"group_id": "g_demo", "actor_id": "dev", "provider_thread_id": "thread-12345678"}),
                encoding="utf-8",
            )
            log = root / "usage.jsonl"
            log.write_text(
                json.dumps({
                    "t": "2026-12-28T10:00:00Z",
                    "agent": "codex",
                    "session": "thread-12345678",
                    "status": 200,
                    "in": 100,
                    "out": 50,
                    "up_bytes": 9000,
                    "plain_bytes": 4500,
                    "down_bytes": 1200,
                    "tries": 2,
                }) + "\n",
                encoding="utf-8",
            )

            owners = collect.Ownership({})
            owners.scan({"g_demo": {"group_id": "g_demo", "title": "Demo", "created_at": "2026-01-01"}}, data_dir=root)
            buckets = collect.transfers(owners, log_path=log)
            rows = [{
                "time": "2026-12-28T10:00:00+00:00",
                "agent": "codex",
                "session": "thread-12345678",
                "status": "200",
                "input_tokens": "100",
                "cache_read_tokens": "400",
                "cache_write_tokens": "0",
                "output_tokens": "50",
                "reasoning_tokens": "20",
                "cost_usd": "0.0125",
                "requested_model": "relay/model-a",
                "served_model": "model-a",
                "source": "gateway",
            }]
            groups = collect.summarize(owners, rows, buckets)
            self.assertEqual(len(groups), 1)
            entry = groups[0]["rows"][0]
            self.assertEqual(entry["actor"], "dev")
            self.assertEqual(entry["input"], 100)
            self.assertEqual(entry["read"], 400)
            self.assertEqual(entry["output"], 50)
            self.assertEqual(entry["plain"], 4500)
            self.assertEqual(entry["cost"], 12500)


if __name__ == "__main__":
    unittest.main()
