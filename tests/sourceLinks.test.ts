import { describe, expect, it } from "vitest";
import { getSourceLinkLabel, getSourceLinks } from "../src/config/source";

describe("getSourceLinks", () => {
  it("pins source and licence links to a valid deployed commit", () => {
    expect(getSourceLinks("https://github.com/example/fork/", "ABCDEF1234567")).toEqual({
      isVersionPinned: true,
      licenseUrl: "https://github.com/example/fork/blob/abcdef1234567/LICENSE",
      repositoryUrl: "https://github.com/example/fork",
      versionUrl: "https://github.com/example/fork/tree/abcdef1234567",
    });
  });

  it("uses the canonical repository and deployed licence when configuration is missing", () => {
    expect(getSourceLinks(undefined, undefined)).toEqual({
      isVersionPinned: false,
      licenseUrl: "/LICENSE.txt",
      repositoryUrl: "https://github.com/akkikumar72/Akki-Pdf-editor",
      versionUrl: "https://github.com/akkikumar72/Akki-Pdf-editor",
    });
  });

  it("rejects unsafe or ambiguous repository and commit values", () => {
    for (const repository of [
      "http://github.com/example/fork",
      "https://user@github.com/example/fork",
      "https://gitlab.com/example/fork",
      "https://github.com/example/fork/tree/main",
      "https://github.com/example/fork?tab=readme",
      "https://github.com/example/fork#readme",
      42,
      "not a URL",
    ]) {
      const links = getSourceLinks(repository, "not-a-sha");
      expect(links.repositoryUrl).toBe("https://github.com/akkikumar72/Akki-Pdf-editor");
      expect(links.isVersionPinned).toBe(false);
    }
  });

  it("labels pinned source", () => {
    expect(getSourceLinkLabel(true)).toBe("Corresponding source");
    expect(getSourceLinkLabel(false)).toBe("Source repository");
  });
});
