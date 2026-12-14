import argparse
from calendar import isleap
from datetime import date, datetime
from pathlib import Path
from xml.etree import ElementTree
from zoneinfo import ZoneInfo


SVG = "http://www.w3.org/2000/svg"
NAMESPACES = {"svg": SVG}


def read_svg(path):
    root = ElementTree.parse(path).getroot()
    if root.tag != f"{{{SVG}}}svg" or len(root) == 0:
        raise ValueError(f"Invalid SVG: {path}")
    return root


def validate(directory, require_today):
    saying = read_svg(directory / "daily-saying.svg")
    dots = read_svg(directory / "365dots.svg")
    day = date.fromisoformat(saying.findtext(".//svg:text", "", NAMESPACES))
    year = dots.findtext(".//svg:text[@class='text-year']", "", NAMESPACES)
    progress = dots.findtext(".//svg:text[@class='text-progress']", "", NAMESPACES)
    if year != str(day.year) or progress != f"{day.timetuple().tm_yday}/{365 + isleap(day.year)}":
        raise ValueError(f"The year progress image does not match the daily saying date {day}")

    today = datetime.now(ZoneInfo("Asia/Shanghai")).date()
    if require_today and day != today:
        raise ValueError(f"The published images are for {day}, expected {today}")
    print(f"Validated both profile images for {day}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    parser.add_argument("--today", action="store_true")
    args = parser.parse_args()
    try:
        validate(args.directory, args.today)
    except (OSError, ValueError, ElementTree.ParseError) as error:
        raise SystemExit(str(error)) from error
