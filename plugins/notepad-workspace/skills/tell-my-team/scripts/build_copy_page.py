#!/usr/bin/env python3
"""Build an offline, editable HTML clipboard page from an authored message."""
import argparse
import html
from html.parser import HTMLParser
import json
from pathlib import Path
from urllib.parse import urlparse


class MessageValidator(HTMLParser):
    tags = {"p", "strong", "b", "em", "i", "ul", "ol", "li", "br", "a", "code"}

    def handle_starttag(self, tag, attrs):
        if tag not in self.tags:
            raise ValueError(f"Unsupported message tag: {tag}")
        for key, value in attrs:
            if tag != "a" or key not in {"href", "title"}:
                raise ValueError(f"Unsupported attribute: {tag}.{key}")
            if key == "href" and urlparse(value or "").scheme not in {"https", "http", "mailto"}:
                raise ValueError("Links must use https, http, or mailto")
        if tag == "a" and not dict(attrs).get("href"):
            raise ValueError("Every link needs an href")

    def handle_endtag(self, tag):
        if tag not in self.tags:
            raise ValueError(f"Unsupported message tag: {tag}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("message", type=Path, help='JSON with "title" and "html"')
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    message = json.loads(args.message.read_text())
    fragment = message["html"]
    validator = MessageValidator()
    validator.feed(fragment)
    validator.close()
    template = (Path(__file__).resolve().parent.parent / "assets/copy-message.html").read_text()
    page = template.replace("__TITLE__", html.escape(message["title"]))
    page = page.replace("__MESSAGE_HTML__", fragment)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(page)
    print(args.output)


if __name__ == "__main__":
    main()
