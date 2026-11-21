export interface PackageFile { path: string; purpose: string }

export function packageReadme(title: string, files: readonly PackageFile[]): string {
  return [title, '', ...files.map(({ path, purpose }) => `  ${path} — ${purpose}`), ''].join('\n')
}
