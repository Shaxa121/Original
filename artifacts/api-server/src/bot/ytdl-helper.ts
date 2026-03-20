import { createRequire } from "module";

const _require = createRequire(import.meta.url);

export interface YtdlFormat {
  url?: string;
  mimeType?: string;
  qualityLabel?: string;
  audioBitrate?: number;
  bitrate?: number;
  hasAudio?: boolean;
  hasVideo?: boolean;
  container?: string;
  quality?: string;
}

export interface YtdlVideoDetails {
  title: string;
  lengthSeconds: string;
  author: { name: string };
  videoId: string;
  description?: string;
  thumbnails?: Array<{ url: string; width: number; height: number }>;
}

export interface YtdlInfo {
  formats: YtdlFormat[];
  videoDetails: YtdlVideoDetails;
}

interface YtdlModule {
  getInfo(url: string, options?: object): Promise<YtdlInfo>;
  chooseFormat(
    formats: YtdlFormat[],
    options: {
      quality?: string | number | string[];
      filter?: string | ((format: YtdlFormat) => boolean);
    }
  ): YtdlFormat;
}

const ytdlLib = _require("@distube/ytdl-core") as YtdlModule;

export function getInfo(url: string): Promise<YtdlInfo> {
  return ytdlLib.getInfo(url);
}

export function chooseFormat(
  formats: YtdlFormat[],
  options: { quality?: string | number | string[]; filter?: string | ((f: YtdlFormat) => boolean) }
): YtdlFormat {
  return ytdlLib.chooseFormat(formats, options);
}
