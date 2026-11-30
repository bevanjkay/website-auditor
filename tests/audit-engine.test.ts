import type { ExtractedPage } from "@website-auditor/audit-engine";

import {
  analyseSecurityHeaders,
  buildAllowSuggestions,
  buildDenySuggestions,
  buildDiscoveryPreview,
  buildDuplicateContentIssues,
  buildPageIssues,
  buildRedirectIssues,
  detectTypos,
  extractLighthouseFindings,
  findFaviconHref,
  findOrphanPages,
  isCheckableLinkTarget,
  isTemporaryResourceFailure,
  looksLikeFileUrl,
  parseRobotsForSitemaps,
  parseSitemapXml,
  recheckTemporaryFailures,
  redirectsAwayFromSite,
  runAudit,
} from "@website-auditor/audit-engine";

import { describe, expect, it } from "vitest";

function makeExtractedPage(overrides: Partial<ExtractedPage> = {}): ExtractedPage {
  return {
    finalUrl: "https://example.com/page",
    httpStatus: 200,
    title: "A perfectly reasonable page title",
    metaDescription: "A meta description that comfortably sits within the recommended length window for search.",
    h1s: ["A distinct primary heading"],
    lang: "en",
    canonicalUrl: "https://example.com/page",
    links: [],
    visibleText: Array.from({ length: 200 }, (_, index) => `word${index}`).join(" "),
    imageSourcesMissingAlt: [],
    imageSourcesMissingDimensions: [],
    robotsMeta: null,
    structuredDataCount: 1,
    ogTitle: "Title",
    ogImage: "https://example.com/image.png",
    ogDescription: "Description",
    twitterCard: "summary",
    hasViewport: true,
    headingLevels: [1, 2, 2, 3],
    insecureResources: [],
    failedResources: [],
    scriptErrors: [],
    ...overrides,
  };
}

describe("audit-engine helpers", () => {
  it("parses robots sitemap directives", () => {
    expect(parseRobotsForSitemaps(`
      User-agent: *
      Sitemap: https://example.com/sitemap.xml
      Sitemap: /news-sitemap.xml
    `, "https://example.com")).toEqual([
      "https://example.com/sitemap.xml",
      "https://example.com/news-sitemap.xml",
    ]);
  });

  it("parses sitemap index and url set xml", () => {
    expect(parseSitemapXml(`
      <sitemapindex>
        <sitemap><loc>https://example.com/sitemap-a.xml</loc></sitemap>
      </sitemapindex>
    `)).toEqual({
      urls: [],
      sitemapIndexes: ["https://example.com/sitemap-a.xml"],
    });

    expect(parseSitemapXml(`
      <urlset>
        <url><loc>https://example.com/</loc></url>
        <url><loc>https://example.com/about</loc></url>
      </urlset>
    `)).toEqual({
      urls: ["https://example.com/", "https://example.com/about"],
      sitemapIndexes: [],
    });
  });

  it("flags duplicate page titles", () => {
    const issues = buildDuplicateContentIssues([
      {
        url: "https://example.com",
        canonicalUrl: null,
        httpStatus: 200,
        depth: 0,
        fromSitemap: true,
        title: "Home",
        metaDescription: "Desc",
        h1: "Home",
        wordCount: 10,
        renderedAt: new Date().toISOString(),
        pageDigest: "a",
      },
      {
        url: "https://example.com/about",
        canonicalUrl: null,
        httpStatus: 200,
        depth: 1,
        fromSitemap: true,
        title: "Home",
        metaDescription: "Other",
        h1: "About",
        wordCount: 9,
        renderedAt: new Date().toISOString(),
        pageDigest: "b",
      },
    ]);

    const duplicateTitleIssues = issues.filter(issue => issue.code === "duplicate_title");
    expect(duplicateTitleIssues).toHaveLength(1);
    expect(duplicateTitleIssues[0]).toMatchObject({
      evidence: {
        title: "Home",
        urls: ["https://example.com", "https://example.com/about"],
      },
    });
  });

  it("does not flag duplicate titles when the same page URL is repeated", () => {
    const issues = buildDuplicateContentIssues([
      {
        url: "https://example.com/connecthub",
        canonicalUrl: null,
        httpStatus: 200,
        depth: 0,
        fromSitemap: true,
        title: "Connect | Example",
        metaDescription: "Desc",
        h1: "Connect",
        wordCount: 10,
        renderedAt: new Date().toISOString(),
        pageDigest: "a",
      },
      {
        url: "https://example.com/connecthub",
        canonicalUrl: null,
        httpStatus: 200,
        depth: 1,
        fromSitemap: false,
        title: "Connect | Example",
        metaDescription: "Desc",
        h1: "Connect",
        wordCount: 10,
        renderedAt: new Date().toISOString(),
        pageDigest: "b",
      },
    ]);

    expect(issues.some(issue => issue.code === "duplicate_title")).toBe(false);
    expect(issues.some(issue => issue.code === "duplicate_meta_description")).toBe(false);
  });

  it("detects likely typos while ignoring allowlisted terms", async () => {
    const matches = await detectTypos("The langing page has a typo but nuxt should not trigger.");
    expect(matches.some(match => match.word === "langing")).toBe(true);
    expect(matches.some(match => match.word === "nuxt")).toBe(false);
  });

  it("uses the configured dictionary for typo checks", async () => {
    await expect(detectTypos("colour", "en-gb")).resolves.toEqual([]);
    await expect(detectTypos("colour", "en-us")).resolves.toEqual([
      expect.objectContaining({
        word: "colour",
      }),
    ]);
  });

  it("preserves original casing for case-sensitive dictionary words", async () => {
    await expect(detectTypos("Watch on YouTube from your iPhone.")).resolves.toEqual([]);
  });

  it("returns spelling suggestions and suppresses allowlisted words", async () => {
    const matches = await detectTypos("langing", "en");
    expect(matches).toEqual([
      expect.objectContaining({
        word: "langing",
        suggestions: expect.any(Array),
      }),
    ]);
    expect(matches[0]?.suggestions.length).toBeGreaterThan(0);

    await expect(detectTypos("langing", "en", ["langing"])).resolves.toEqual([]);
  });

  it("skips URLs and css selector-like tokens during typo detection", async () => {
    const matches = await detectTypos("Visit https://example.com/test-page and check .btn-primary on www.example.com.");
    expect(matches.some(match => match.word === "btn")).toBe(false);
    expect(matches.some(match => match.word === "primary")).toBe(false);
    expect(matches.some(match => match.word === "example")).toBe(false);
  });

  it("ignores non-http link targets for broken-link checking", () => {
    expect(isCheckableLinkTarget("https://example.com/contact")).toBe(true);
    expect(isCheckableLinkTarget("http://example.com/contact")).toBe(true);
    expect(isCheckableLinkTarget("mailto:test@example.com")).toBe(false);
    expect(isCheckableLinkTarget("tel:+61312345678")).toBe(false);
    expect(isCheckableLinkTarget("javascript:void(0)")).toBe(false);
  });

  it("treats redirects outside the audited host as off-site", () => {
    expect(redirectsAwayFromSite("https://www.youtube.com/@gatewaychurchgeelong", { host: "gc.org.au" })).toBe(true);
    expect(redirectsAwayFromSite("https://gc.org.au/connecthub", { host: "gc.org.au" })).toBe(false);
  });

  it("applies allow and deny discovery rules with deny taking precedence", () => {
    const preview = buildDiscoveryPreview({
      generatedAt: new Date().toISOString(),
      hasSitemap: true,
      source: "sitemap",
      sitemapUrls: [
        "https://example.com/blog/post-a",
        "https://example.com/blog/tag/seo",
      ],
      entries: [
        { url: "https://example.com/blog/post-a", source: "sitemap" },
        { url: "https://example.com/blog/tag/seo", source: "sitemap" },
        { url: "https://example.com/about", source: "sitemap" },
      ],
    }, {
      allow: [
        { matcher: "glob", pattern: "https://example.com/blog/**" },
      ],
      deny: [
        { matcher: "glob", pattern: "**/tag/**" },
      ],
    });

    expect(preview.included).toBe(1);
    expect(preview.excluded).toBe(2);
    expect(preview.entries.find(entry => entry.url.endsWith("/post-a"))?.status).toBe("included");
    expect(preview.entries.find(entry => entry.url.endsWith("/tag/seo"))?.matchedRule?.mode).toBe("deny");
    expect(preview.entries.find(entry => entry.url.endsWith("/about"))?.matchedRule).toBeNull();
  });

  it("suggests deny patterns for common WordPress archive URLs", () => {
    const suggestions = buildDenySuggestions(buildDiscoveryPreview({
      generatedAt: new Date().toISOString(),
      hasSitemap: true,
      source: "sitemap",
      sitemapUrls: [],
      entries: [
        { url: "https://example.com/category/news", source: "sitemap" },
        { url: "https://example.com/tag/seo", source: "sitemap" },
        { url: "https://example.com/post-a?replytocom=123", source: "sitemap" },
      ],
    }));

    expect(suggestions.some(suggestion => suggestion.pattern === "**/category/**")).toBe(true);
    expect(suggestions.some(suggestion => suggestion.pattern === "**/tag/**")).toBe(true);
    expect(suggestions.some(suggestion => suggestion.pattern === "**?replytocom=*")).toBe(true);
  });

  it("suggests allow presets for common discovered sections", () => {
    const suggestions = buildAllowSuggestions(buildDiscoveryPreview({
      generatedAt: new Date().toISOString(),
      hasSitemap: true,
      source: "sitemap",
      sitemapUrls: [],
      entries: [
        { url: "https://example.com/blog/post-a", source: "sitemap" },
        { url: "https://example.com/blog/post-b", source: "sitemap" },
        { url: "https://example.com/docs/getting-started", source: "sitemap" },
        { url: "https://example.com/docs/api", source: "sitemap" },
        { url: "https://example.com/category/news", source: "sitemap" },
      ],
    }));

    expect(suggestions.some(suggestion => suggestion.matcher === "prefix" && suggestion.pattern === "https://example.com/blog")).toBe(true);
    expect(suggestions.some(suggestion => suggestion.matcher === "prefix" && suggestion.pattern === "https://example.com/docs")).toBe(true);
    expect(suggestions.some(suggestion => suggestion.pattern === "https://example.com/category")).toBe(false);
  });

  it("extracts reviewable lighthouse findings from failed audits", () => {
    const findings = extractLighthouseFindings({
      categories: {
        performance: {
          auditRefs: [
            { id: "largest-contentful-paint" },
          ],
        },
        seo: {
          auditRefs: [
            { id: "document-title" },
          ],
        },
      },
      audits: {
        "largest-contentful-paint": {
          id: "largest-contentful-paint",
          title: "Largest Contentful Paint element",
          description: "Largest Contentful Paint marks the render time of the largest image or text block visible within the viewport.",
          score: 0.31,
          scoreDisplayMode: "numeric",
          displayValue: "4.4 s",
          details: {
            type: "table",
            items: [
              {
                node: {
                  type: "node",
                  selector: "main img.hero",
                  snippet: "<img class=\"hero\" src=\"/hero.jpg\">",
                  nodeLabel: "Hero image",
                },
              },
              {
                location: {
                  type: "source-location",
                  url: "https://example.com/assets/app.js",
                  line: 24,
                  column: 7,
                },
              },
            ],
          },
        },
        "document-title": {
          id: "document-title",
          title: "Document has a `<title>` element",
          description: "Titles are critical to giving users a quick insight into the content of a result and why it is relevant to their query.",
          score: 1,
          scoreDisplayMode: "binary",
          displayValue: "Passed",
        },
      },
    });

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      id: "largest-contentful-paint",
      category: "performance",
      title: "Largest Contentful Paint element",
      score: 31,
      displayValue: "4.4 s",
      targets: [
        expect.objectContaining({
          kind: "node",
          selector: "main img.hero",
          nodeLabel: "Hero image",
        }),
        expect.objectContaining({
          kind: "source-location",
          url: "https://example.com/assets/app.js",
          line: 25,
          column: 8,
        }),
      ],
    });
  });

  it("returns a cancelled result when stop is requested before crawling begins", async () => {
    const result = await runAudit("https://example.com", {
      maxPages: 10,
      maxDepth: 2,
      pageTimeoutMs: 1000,
      browserConcurrency: 1,
      linkConcurrency: 1,
    }, {
      fetchImpl: async () => new Response("", {
        status: 404,
      }),
      shouldCancel: async () => true,
    });

    expect(result.status).toBe("cancelled");
    expect(result.pages).toHaveLength(0);
    expect(result.links).toHaveLength(0);
    expect(result.events.some(event => event.message === "Audit cancelled")).toBe(true);
  });
});

describe("buildPageIssues content checks", () => {
  const pageUrl = "https://example.com/page";
  const codesFor = (page: ExtractedPage): string[] =>
    buildPageIssues(pageUrl, page, []).map(issue => issue.code);

  it("produces no extra issues for a healthy page", () => {
    expect(codesFor(makeExtractedPage())).toEqual([]);
  });

  it("flags overly long and overly short titles", () => {
    expect(codesFor(makeExtractedPage({
      title: "x".repeat(61),
    }))).toContain("long_title");
    expect(codesFor(makeExtractedPage({ title: "Hi" }))).toContain("short_title");
  });

  it("flags short meta descriptions", () => {
    expect(codesFor(makeExtractedPage({ metaDescription: "Too short." }))).toContain("short_meta_description");
  });

  it("flags thin content below the word threshold", () => {
    expect(codesFor(makeExtractedPage({ visibleText: "only a handful of words here" }))).toContain("thin_content");
  });

  it("flags a canonical pointing at another host", () => {
    expect(codesFor(makeExtractedPage({ canonicalUrl: "https://other.com/page" }))).toContain("canonical_offsite");
    expect(codesFor(makeExtractedPage({ canonicalUrl: "/page" }))).not.toContain("canonical_offsite");
  });

  it("flags an H1 that duplicates the title", () => {
    expect(codesFor(makeExtractedPage({
      title: "Same Heading",
      h1s: ["same heading"],
    }))).toContain("h1_matches_title");
  });

  it("flags missing viewport and incomplete social meta", () => {
    expect(codesFor(makeExtractedPage({ hasViewport: false }))).toContain("missing_viewport");
    expect(codesFor(makeExtractedPage({ ogImage: null }))).toContain("incomplete_social_meta");
  });

  it("flags skipped heading levels", () => {
    expect(codesFor(makeExtractedPage({
      headingLevels: [1, 3],
    }))).toContain("heading_hierarchy_skip");
    expect(codesFor(makeExtractedPage({
      headingLevels: [1, 2, 3],
    }))).not.toContain("heading_hierarchy_skip");
  });

  it("flags images missing dimensions", () => {
    expect(codesFor(makeExtractedPage({
      imageSourcesMissingDimensions: ["/a.png"],
    }))).toContain("images_missing_dimensions");
  });

  it("flags mixed content only on https pages", () => {
    expect(codesFor(makeExtractedPage({
      insecureResources: ["http://cdn.example.com/a.js"],
    }))).toContain("mixed_content");
    expect(buildPageIssues("http://example.com/page", makeExtractedPage({
      insecureResources: ["http://cdn.example.com/a.js"],
    }), [])
      .map(issue => issue.code)).not.toContain("mixed_content");
  });
});

describe("looksLikeFileUrl", () => {
  it("recognises documents, images and media by their path", () => {
    expect(looksLikeFileUrl("https://example.com/files/term-4-newsletter.PDF")).toBe(true);
    expect(looksLikeFileUrl("https://example.com/wp-content/uploads/hero.jpg?ver=2")).toBe(true);
    expect(looksLikeFileUrl("https://example.com/events/rally.ics")).toBe(true);
  });

  it("leaves pages alone, including ones whose query mentions a file", () => {
    expect(looksLikeFileUrl("https://example.com/about/")).toBe(false);
    expect(looksLikeFileUrl("https://example.com/download?file=report.pdf")).toBe(false);
    expect(looksLikeFileUrl("https://example.com/index.php")).toBe(false);
  });
});

describe("resource and script checks", () => {
  const pageUrl = "https://example.com/page";

  it("reports resources that failed to load, as an error when the site's own files are missing", () => {
    const issues = buildPageIssues(pageUrl, makeExtractedPage({
      failedResources: [
        { url: "https://example.com/wp-content/uploads/hero.jpg", status: 404, type: "image" },
        { url: "https://cdn.other.test/widget.js", status: null, type: "script" },
      ],
    }), []);
    const issue = issues.find(entry => entry.code === "broken_resource");

    expect(issue?.severity).toBe("error");
    expect(issue?.message).toContain("2 resources failed to load");
  });

  it("treats third-party failures alone as a warning", () => {
    const issues = buildPageIssues(pageUrl, makeExtractedPage({
      failedResources: [
        { url: "https://cdn.other.test/widget.js", status: 500, type: "script" },
      ],
    }), []);

    expect(issues.find(entry => entry.code === "broken_resource")?.severity).toBe("warning");
  });

  it("reports uncaught JavaScript errors", () => {
    const issues = buildPageIssues(pageUrl, makeExtractedPage({
      scriptErrors: ["TypeError: x is undefined"],
    }), []);

    expect(issues.find(entry => entry.code === "js_error")?.message).toContain("TypeError: x is undefined");
  });
});

describe("site health checks", () => {
  it("lists missing security headers and escalates when HTTPS is not enforced", () => {
    const issue = analyseSecurityHeaders(new Headers({ "x-content-type-options": "nosniff" }), true);

    expect(issue?.severity).toBe("warning");
    expect(issue?.message).toContain("Strict-Transport-Security");
    expect(issue?.message).not.toContain("X-Content-Type-Options");
  });

  it("accepts a page with the expected headers", () => {
    expect(analyseSecurityHeaders(new Headers({
      "strict-transport-security": "max-age=31536000",
      "x-content-type-options": "nosniff",
      "content-security-policy": "frame-ancestors 'self'",
      "referrer-policy": "strict-origin-when-cross-origin",
    }), true)).toBeNull();
  });

  it("finds the favicon declared in the page head", () => {
    expect(findFaviconHref("<link rel=\"stylesheet\" href=\"/a.css\"><link href=\"/img/icon.png\" rel=\"shortcut icon\">", "https://example.com/")).toBe("https://example.com/img/icon.png");
    expect(findFaviconHref("<link rel=\"apple-touch-icon\" href=\"/touch.png\">", "https://example.com/")).toBeNull();
  });
});

describe("redirect and sitemap checks", () => {
  const link = (sourceUrl: string, targetUrl: string) => ({
    sourceUrl,
    targetUrl,
    targetType: "internal" as const,
    httpStatus: 200,
    isBroken: false,
    anchorText: null,
    nofollow: false,
  });

  it("groups internal links to redirects by page and flags chains", () => {
    const issues = buildRedirectIssues(
      [
        link("https://example.com/", "https://example.com/old"),
        link("https://example.com/", "https://example.com/older"),
        link("https://example.com/about", "https://example.com/fine"),
      ],
      new Map([
        [
          "https://example.com/old",
          [
            { url: "https://example.com/new", status: 301 },
          ],
        ],
        [
          "https://example.com/older",
          [
            { url: "https://example.com/old", status: 301 },
            { url: "https://example.com/new", status: 301 },
          ],
        ],
      ]),
    );

    expect(issues).toHaveLength(1);
    expect(issues[0]?.pageUrl).toBe("https://example.com/");
    expect(issues[0]?.severity).toBe("warning");
    expect(issues[0]?.message).toContain("2 links");
  });

  it("finds sitemap pages that no crawled page links to", () => {
    const page = (url: string) => ({
      url,
      canonicalUrl: null,
      httpStatus: 200,
      depth: 0,
      fromSitemap: true,
      title: null,
      metaDescription: null,
      h1: null,
      wordCount: 0,
      renderedAt: "",
      pageDigest: "",
    });
    const issues = findOrphanPages(
      [
        page("https://example.com/"),
        page("https://example.com/about"),
        page("https://example.com/hidden"),
      ],
      [
        link("https://example.com/", "https://example.com/about/"),
      ],
      "https://example.com/",
    );

    expect(issues.map(issue => issue.pageUrl)).toEqual(["https://example.com/hidden"]);
  });

  it("counts pages reached through a redirect as linked, and skips error pages", () => {
    const page = (url: string, httpStatus = 200) => ({
      url,
      canonicalUrl: null,
      httpStatus,
      depth: 0,
      fromSitemap: true,
      title: null,
      metaDescription: null,
      h1: null,
      wordCount: 0,
      renderedAt: "",
      pageDigest: "",
    });
    const issues = findOrphanPages(
      [
        page("https://example.com/new"),
        page("https://example.com/gone", 404),
      ],
      [
        link("https://example.com/", "https://example.com/old"),
      ],
      "https://example.com/",
      new Map([
        [
          "https://example.com/old",
          [
            { url: "https://example.com/new/", status: 301 },
          ],
        ],
      ]),
    );

    expect(issues).toEqual([]);
  });
});

describe("recheckTemporaryFailures", () => {
  const resource = (url: string, status: number | null, error?: string) => ({
    url,
    status,
    type: "script",
    ...(error
      ? { error }
      : {}),
  });

  it("treats rate limits, server errors and dropped connections as temporary", () => {
    expect(isTemporaryResourceFailure(resource("https://a.test/x.js", 502))).toBe(true);
    expect(isTemporaryResourceFailure(resource("https://a.test/x.js", 429))).toBe(true);
    expect(isTemporaryResourceFailure(resource("https://a.test/x.js", null, "net::ERR_CONNECTION_RESET"))).toBe(true);
    expect(isTemporaryResourceFailure(resource("https://a.test/x.js", 404))).toBe(false);
    expect(isTemporaryResourceFailure(resource("https://a.test/x.js", null, "net::ERR_BLOCKED_BY_ORB"))).toBe(false);
  });

  it("drops resources that load on a second try and keeps the rest", async () => {
    const statuses: Record<string, number> = { "https://a.test/flaky.js": 200, "https://a.test/down.js": 503 };
    const fetched: string[] = [];
    const result = await recheckTemporaryFailures([
      resource("https://a.test/flaky.js", 502),
      resource("https://a.test/down.js", 502),
      resource("https://a.test/missing.js", 404),
    ], async (url) => {
      fetched.push(url);
      return statuses[url] ?? 500;
    }, 0);

    expect(result).toEqual([
      resource("https://a.test/down.js", 503),
      resource("https://a.test/missing.js", 404),
    ]);
    expect(fetched.sort()).toEqual(["https://a.test/down.js", "https://a.test/flaky.js"]);
  });

  it("stops retrying a host once one of its retries fails", async () => {
    const fetched: string[] = [];
    const failures = Array.from({ length: 12 }, (_, index) => resource(`https://down.test/${index}.js`, 502));
    const result = await recheckTemporaryFailures([
      ...failures,
      resource("https://ok.test/a.js", 502),
    ], async (url) => {
      fetched.push(url);
      await new Promise(resolve => setTimeout(resolve, 5));
      return url.startsWith("https://ok.test/")
        ? 200
        : 503;
    }, 0);

    expect(result).toHaveLength(12);
    expect(fetched).toContain("https://ok.test/a.js");
    expect(fetched.filter(url => url.startsWith("https://down.test/")).length).toBeLessThan(12);
  });

  it("keeps a resource whose second request throws", async () => {
    const failed = resource("https://a.test/x.js", null, "net::ERR_TIMED_OUT");
    await expect(recheckTemporaryFailures([failed], async () => {
      throw new Error("offline");
    }, 0)).resolves.toEqual([failed]);
  });

  it("skips the second request when nothing failed temporarily", async () => {
    let calls = 0;
    const missing = resource("https://a.test/missing.js", 404);
    await expect(recheckTemporaryFailures([missing], async () => {
      calls += 1;
      return 200;
    })).resolves.toEqual([missing]);
    expect(calls).toBe(0);
  });
});
