const DEFAULT_SOURCE_REPOSITORY_URL = "https://github.com/akkikumar72/Akki-Pdf-editor";

export type SourceLinks = {
  isVersionPinned: boolean;
  licenseUrl: string;
  repositoryUrl: string;
  versionUrl: string;
};

function parseGitHubRepositoryUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;

  try {
    const url = new URL(value.trim());
    const pathSegments = url.pathname.split("/").filter(Boolean);
    if (
      url.protocol !== "https:" ||
      url.hostname !== "github.com" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      pathSegments.length !== 2
    ) {
      return null;
    }
    return `https://github.com/${pathSegments.join("/")}`;
  } catch {
    return null;
  }
}

export function getSourceLinks(repositoryValue: unknown, commitValue: unknown): SourceLinks {
  const repositoryUrl = parseGitHubRepositoryUrl(repositoryValue) ?? DEFAULT_SOURCE_REPOSITORY_URL;
  const commitSha =
    typeof commitValue === "string" && /^[0-9a-f]{7,40}$/i.test(commitValue) ? commitValue.toLowerCase() : null;

  return {
    isVersionPinned: commitSha !== null,
    licenseUrl: commitSha ? `${repositoryUrl}/blob/${commitSha}/LICENSE` : "/LICENSE.txt",
    repositoryUrl,
    versionUrl: commitSha ? `${repositoryUrl}/tree/${commitSha}` : repositoryUrl,
  };
}

export const SOURCE_LINKS = getSourceLinks(
  import.meta.env.VITE_SOURCE_REPOSITORY_URL,
  import.meta.env.VITE_SOURCE_COMMIT_SHA,
);
export const SOURCE_VERSION_URL = SOURCE_LINKS.versionUrl;
export const LICENSE_URL = SOURCE_LINKS.licenseUrl;
export function getSourceLinkLabel(isVersionPinned: boolean): string {
  return isVersionPinned ? "Corresponding source" : "Source repository";
}
export const SOURCE_LINK_LABEL = getSourceLinkLabel(SOURCE_LINKS.isVersionPinned);
export const COPYRIGHT_HOLDER = "Akkivo";
