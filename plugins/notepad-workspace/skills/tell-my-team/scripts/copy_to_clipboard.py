#!/usr/bin/env python3
"""Put an authored message on the macOS clipboard as rich HTML plus a plain-text fallback.

For hosts whose chat cannot render or copy formatting (GitHub Copilot in VS Code): pasting into Teams then keeps
bold text, lists and clickable links, as a copy from a browser would. Takes the same JSON as build_copy_page.py.
"""
import argparse
from html.parser import HTMLParser
import json
from pathlib import Path
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_copy_page import MessageValidator  # noqa: E402

JXA = """
ObjC.import('AppKit');
function run(argv) {
  const pb = $.NSPasteboard.generalPasteboard;
  pb.clearContents;
  pb.setStringForType($(argv[0]), $.NSPasteboardTypeHTML);
  pb.setStringForType($(argv[1]), $.NSPasteboardTypeString);
  return 'ok';
}
"""


class PlainText(HTMLParser):
    """The plain-text fallback: paragraphs and list items on their own lines, link targets kept after the text."""

    def __init__(self):
        super().__init__()
        self.parts, self.href, self.link_text = [], None, []

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            self.href, self.link_text = dict(attrs).get("href"), []
        elif tag == "li":
            self.parts.append("- ")
        elif tag == "br":
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag == "a":
            text = "".join(self.link_text)
            if self.href and text.strip() != self.href:
                self.parts.append(f" ({self.href})")
            self.href = None
        elif tag in {"p", "ul", "ol"}:
            self.parts.append("\n\n")
        elif tag == "li":
            self.parts.append("\n")

    def handle_data(self, data):
        if self.href is not None:
            self.link_text.append(data)
        self.parts.append(data)

    def text(self):
        lines = "".join(self.parts).splitlines()
        cleaned, blank = [], False
        for line in (line.rstrip() for line in lines):
            if line or not blank:
                cleaned.append(line)
            blank = not line
        return "\n".join(cleaned).strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("message", type=Path, help='JSON with "title" and "html"')
    args = parser.parse_args()
    fragment = json.loads(args.message.read_text())["html"]
    validator = MessageValidator()
    validator.feed(fragment)
    validator.close()
    plain = PlainText()
    plain.feed(fragment)
    plain.close()
    rich = f'<div style="font-family:Arial,sans-serif;font-size:14px">{fragment}</div>'
    result = subprocess.run(
        ["osascript", "-l", "JavaScript", "-e", JXA, rich, plain.text()],
        capture_output=True, text=True, check=False)
    if result.returncode != 0 or result.stdout.strip() != "ok":
        sys.exit(f"Could not write the clipboard: {result.stderr.strip() or result.stdout.strip()}")
    print("Copied with formatting and links. Paste normally into Teams.")


if __name__ == "__main__":
    main()
