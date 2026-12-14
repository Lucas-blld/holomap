import { describe, expect, it } from "vitest";
import { parseFeed, teaser } from "../server/collector/rssParser";
import { youtubeIdFromUrl } from "../server/collector/video";
import { findPlaceInText } from "../server/collector/geocode";
import { titleFromUrl, unzipFirst } from "../server/collector/sources/gdelt";
import { deflateRawSync } from "node:zlib";

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:georss="http://www.georss.org/georss">
  <channel>
    <title>World</title>
    <item>
      <title><![CDATA[Floods hit <b>Kenya</b> &amp; Somalia]]></title>
      <link>https://example.com/news/floods</link>
      <description><![CDATA[<p>Heavy rains have caused floods.</p>]]></description>
      <pubDate>Wed, 09 Dec 2026 10:00:00 GMT</pubDate>
      <media:content url="https://cdn.example.com/video.mp4" type="video/mp4" />
      <georss:point>-1.29 36.82</georss:point>
    </item>
    <item>
      <title>Summit opens</title>
      <link>https://example.com/news/summit</link>
      <pubDate>Wed, 09 Dec 2026 11:30:00 GMT</pubDate>
      <enclosure url="https://www.youtube.com/watch?v=dQw4w9WgXcQ" type="text/html" />
      <media:content url="https://cdn.example.com/photo.jpg" type="image/jpeg" />
    </item>
    <item>
      <title>Item without link</title>
    </item>
  </channel>
</rss>`;

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom feed</title>
  <entry>
    <title>Atom headline</title>
    <link rel="alternate" href="https://example.org/a/1"/>
    <link rel="enclosure" type="video/mp4" href="https://example.org/a/1.mp4"/>
    <updated>2026-12-09T08:00:00Z</updated>
    <summary>Short summary.</summary>
  </entry>
</feed>`;

describe("parseFeed (RSS 2.0)", () => {
  const items = parseFeed(RSS, "Test");

  it("ignore les éléments sans lien", () => {
    expect(items).toHaveLength(2);
  });

  it("nettoie le HTML et décode les entités", () => {
    expect(items[0]!.title).toBe("Floods hit Kenya & Somalia");
    expect(items[0]!.description).toBe("Heavy rains have caused floods.");
  });

  it("lit la date, la source et les coordonnées GeoRSS", () => {
    expect(items[0]!.publishedAt).toBe("2026-12-09T10:00:00.000Z");
    expect(items[0]!.sourceName).toBe("Test");
    expect(items[0]!.lat).toBeCloseTo(-1.29);
    expect(items[0]!.lon).toBeCloseTo(36.82);
  });

  it("repère une vidéo dans media:content, pas une image", () => {
    expect(items[0]!.videoUrl).toBe("https://cdn.example.com/video.mp4");
  });

  it("repère une vidéo YouTube dans enclosure", () => {
    expect(items[1]!.videoUrl).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  });
});

describe("parseFeed (Atom)", () => {
  it("lit les entrées Atom", () => {
    const [e] = parseFeed(ATOM, "Atom");
    expect(e?.title).toBe("Atom headline");
    expect(e?.url).toBe("https://example.org/a/1");
    expect(e?.videoUrl).toBe("https://example.org/a/1.mp4");
    expect(e?.publishedAt).toBe("2026-12-09T08:00:00.000Z");
  });
});

describe("teaser", () => {
  it("raccourcit un texte long sans couper un mot", () => {
    const long = "Mot ".repeat(200);
    const t = teaser(long, 50);
    expect(t.length).toBeLessThanOrEqual(51);
    expect(t.endsWith("…")).toBe(true);
  });
});

describe("youtubeIdFromUrl", () => {
  it.each([
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "dQw4w9WgXcQ"],
    ["https://youtu.be/dQw4w9WgXcQ?t=3", "dQw4w9WgXcQ"],
    ["https://www.youtube.com/embed/dQw4w9WgXcQ", "dQw4w9WgXcQ"],
    ["https://www.youtube.com/shorts/dQw4w9WgXcQ", "dQw4w9WgXcQ"],
    ["https://example.com/video.mp4", null],
  ])("%s → %s", (url, id) => {
    expect(youtubeIdFromUrl(url)).toBe(id);
  });
});

describe("findPlaceInText", () => {
  it("prend le premier lieu cité", () => {
    expect(findPlaceInText("Former premier calls on world to prevent Sudan becoming failed state worse than Somalia")).toBe("Sudan");
  });
  it("préfère le nom le plus long à position égale", () => {
    expect(findPlaceInText("South Sudan peace talks resume")).toBe("South Sudan");
  });
  it("reconnaît un gentilé", () => {
    expect(findPlaceInText("Ukrainian drones hit refinery")).toBe("Ukraine");
  });
});

describe("GDELT", () => {
  it("tire un titre lisible d'une URL", () => {
    expect(titleFromUrl("https://news.example.com/world/2026/12/09/houthis-strike-saudi-oil-facility-overnight.html")).toBe(
      "Houthis strike saudi oil facility overnight",
    );
    expect(titleFromUrl("https://example.com/article/123456")).toBeNull();
  });

  it("décompresse le premier fichier d'une archive ZIP", () => {
    const content = Buffer.from("a\tb\tc\n1\t2\t3\n");
    const data = deflateRawSync(content);
    const name = Buffer.from("x.csv");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(name.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(content.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(0, 42);
    const cdOffset = local.length + name.length + data.length;
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt32LE(cdOffset, 16);
    const zip = Buffer.concat([local, name, data, cd, name, eocd]);
    expect(unzipFirst(zip).toString()).toBe(content.toString());
  });
});
