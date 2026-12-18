declare module 'revo:assets' {
  export interface EmbeddedAsset {
    body: string;
    encoding: 'utf8' | 'base64';
    contentType: string;
    byteLength: number;
    etag: string;
  }
  export const assets: Record<string, EmbeddedAsset>;
  export const releaseTag: string;
}
