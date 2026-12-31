"""Synthetic Linux process trees for the foreground playback probe."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from pressure import browser_anon_kib


class BrowserMemory(unittest.TestCase):
    def test_descendants_only_and_rewritten_titles(self):
        with TemporaryDirectory() as tmp:
            proc = Path(tmp)

            def process(pid, children="", rss=0, args=None):
                path = proc/str(pid)
                (path/"task"/str(pid)).mkdir(parents=True)
                (path/"task"/str(pid)/"children").write_text(children)
                (path/"status").write_text(f"RssAnon:\t{rss} kB\n")
                if args is not None:
                    (path/"cmdline").write_bytes(args)

            self.assertIsNone(browser_anon_kib(1, proc))
            process(1, "2 3 4", 800)  # probe itself is excluded, 4 exits
            self.assertIsNone(browser_anon_kib(1, proc))
            process(2, "3 5", 60, b"chrome\0--type=gpu-process\0")
            process(3, "", 100, b"chrome --type=renderer --foo\0")
            process(5, "6", 10)  # argv not readable, RSS still counts
            process(6, "", 20, b"chrome\0--type=renderer\0")
            process(7, "", 400, b"xvdata")
            self.assertEqual(browser_anon_kib(1, proc), {"renderer":120, "gpu":60, "other":10})


if __name__ == "__main__":
    unittest.main()
