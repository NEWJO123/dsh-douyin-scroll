#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
tools/forward-pick-test.py —— 采集脚本失败语义的离线测试（2-1）
不联网：注入假 requests + 临时家目录，验证：
  - 全部源失败 ⇒ exit 3 + 结构化 JSON + **不覆盖**旧清单
  - 部分源失败 ⇒ exit 0，sources 标出失败源，候选照常写盘
  - 源成功但 0 候选 ⇒ exit 0，candidates=0（不是失败）
"""
import contextlib
import importlib.util
import io
import json
import os
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
HOME = tempfile.mkdtemp(prefix="douyin-fp-test-")
os.environ["DOUYIN_HOME"] = HOME
os.environ["DSH_HOME"] = HOME
Path(HOME, "out").mkdir(parents=True, exist_ok=True)
Path(HOME, "douyin_cookie.txt").write_text("offline-test-cookie-value", encoding="utf-8")


def load_module():
    spec = importlib.util.spec_from_file_location("forward_pick_mod", HERE / "forward-pick.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


fp = load_module()
fp.HOME = HOME
fp.OUT_JSON = os.path.join(HOME, "forward-pick.json")
fp.OUT_MD = os.path.join(HOME, "out", "forward-test.md")
fp.time.sleep = lambda _s: None


class Resp:
    def __init__(self, status=200, data=None):
        self.status_code = status
        self._data = data if data is not None else {}

    def json(self):
        return self._data


def make_requests(handler):
    class Session:
        def __init__(self, *a, **k):
            self.headers = {}

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def get(self, url, timeout=25):
            return handler(url)

    Sess = Session

    class Req:
        Session = Sess

    return Req


AWM = {
    "aweme_id": "7401234567890123401",
    "desc": "一只猫在吃大白饭，可爱到犯规哈哈哈",
    "duration": 20000,
    "statistics": {"digg_count": 1000, "comment_count": 50, "collect_count": 20, "share_count": 5},
    "author": {"nickname": "猫猫", "sec_uid": "MS4wLjABAAAA_cat"},
    "create_time": int(time.time()) - 3600,
    "share_info": {"share_url": "https://www.iesdouyin.com/share/video/7401234567890123401/"},
}


def run_main(argv=None):
    old_argv = sys.argv
    sys.argv = ["forward-pick.py"] + (argv or [])
    out = io.StringIO()
    err = io.StringIO()
    code = 0
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            fp.main()
    except SystemExit as e:
        code = int(e.code or 0)
    finally:
        sys.argv = old_argv
    return code, out.getvalue(), err.getvalue()


def reset_old():
    Path(fp.OUT_JSON).write_text(json.dumps({"meta": [], "rows": [{"aweme_id": "OLD"}]}), encoding="utf-8")
    old_md = Path(fp.OUT_MD)
    old_md.write_text("# old list\n", encoding="utf-8")


def test_all_sources_fail():
    reset_old()
    old_json = Path(fp.OUT_JSON).read_text(encoding="utf-8")
    old_md = Path(fp.OUT_MD).read_text(encoding="utf-8")
    fp.creq = make_requests(lambda url: Resp(500, {}))
    code, out, _err = run_main()
    assert code == 3, "全部源失败应 exit 3，实际 %s" % code
    payload = json.loads(out.strip().splitlines()[-1])
    assert payload["ok"] is False and payload["stage"] == "collect", payload
    assert len(payload["sources"]) == 4 and all(s["ok"] is False for s in payload["sources"]), payload
    assert Path(fp.OUT_JSON).read_text(encoding="utf-8") == old_json, "全部失败时不能覆盖旧清单"
    assert Path(fp.OUT_MD).read_text(encoding="utf-8") == old_md, "全部失败时不能覆盖旧 md"
    print("  ok 全失败 => exit 3 + 结构化错误 + 旧清单未动")


def test_all_sources_network_error():
    reset_old()
    def boom(url):
        raise RuntimeError("connection reset")
    fp.creq = make_requests(boom)
    code, out, _ = run_main()
    assert code == 3
    payload = json.loads(out.strip().splitlines()[-1])
    assert payload["ok"] is False and "connection reset" in json.dumps(payload["sources"]), payload
    print("  ok 网络异常 => exit 3")


def test_partial_failure():
    reset_old()
    def handler(url):
        if "tab/feed" in url and "refresh_index=1" in url:
            return Resp(200, {"aweme_list": [AWM], "status_code": 0})
        return Resp(429, {})
    fp.creq = make_requests(handler)
    code, out, _ = run_main()
    assert code == 0, "部分源失败应继续 exit 0，实际 %s" % code
    saved = json.loads(Path(fp.OUT_JSON).read_text(encoding="utf-8"))
    assert saved["ok"] is True and len(saved["rows"]) == 1, saved
    assert saved["candidates"] == 1
    oks = [s for s in saved["sources"] if s["ok"]]
    bads = [s for s in saved["sources"] if not s["ok"]]
    assert len(oks) == 1 and len(bads) == 3, saved["sources"]
    assert any("429" in (s.get("error") or "") for s in bads)
    print("  ok 部分失败 => exit 0 + 成功源照常出候选 + 失败源带 error")


def test_success_but_empty_candidates():
    reset_old()
    no_desc = dict(AWM, aweme_id="7401234567890123402", desc="")
    fp.creq = make_requests(lambda url: Resp(200, {"aweme_list": [no_desc], "status_code": 0}))
    code, out, _ = run_main()
    assert code == 0, "有源成功但 0 候选仍应 exit 0（不是采集失败），实际 %s" % code
    saved = json.loads(Path(fp.OUT_JSON).read_text(encoding="utf-8"))
    assert saved["ok"] is True and saved["rows"] == [] and saved["candidates"] == 0, saved
    assert saved["dropped"]["no_desc"] == 1, saved
    print("  ok 源成功但 0 候选 => exit 0 + candidates=0 + dropped 有计数")


def test_missing_cookie_structured():
    reset_old()
    old = Path(HOME, "douyin_cookie.txt").read_text(encoding="utf-8")
    Path(HOME, "douyin_cookie.txt").write_text("", encoding="utf-8")
    try:
        code, out, _ = run_main()
        assert code == 2
        payload = json.loads(out.strip().splitlines()[-1])
        assert payload["ok"] is False and payload["stage"] == "cookie", payload
    finally:
        Path(HOME, "douyin_cookie.txt").write_text(old, encoding="utf-8")
    print("  ok 没登录 => exit 2 + stage=cookie")


def test_atomic_write_no_leftover_tmp():
    p = os.path.join(HOME, "atomic-test.json")
    fp.atomic_write(p, '{"x":1}')
    assert Path(p).read_text(encoding="utf-8") == '{"x":1}'
    left = [n for n in os.listdir(HOME) if ".tmp." in n]
    assert not left, left
    print("  ok atomic_write 无 tmp 残留（并发读者不会读到半截）")


if __name__ == "__main__":
    test_all_sources_fail()
    test_all_sources_network_error()
    test_partial_failure()
    test_success_but_empty_candidates()
    test_missing_cookie_structured()
    test_atomic_write_no_leftover_tmp()
    print("forward-pick-test: 全部通过")
