import { useCallback, useState } from "react";
const audioStyle = { width: 280, maxWidth: "100%", verticalAlign: "middle" } as const;
const videoStyle = {
  width: 440,
  maxWidth: "100%",
  maxHeight: 360,
  verticalAlign: "middle",
} as const;
export interface ClipPlayerProps {
  uri: string;
  mime: string;
  label: string;
  autoPlay?: boolean;
}
export function ClipPlayer({ uri, mime, label, autoPlay }: ClipPlayerProps) {
  const [failed, setFailed] = useState(false);
  const handleError = useCallback(() => setFailed(true), []);
  const Tag = mime.startsWith("video/") ? "video" : "audio";
  if (failed)
    return (
      <span role="status">
        Unable to play {label}. The file may have changed or its codec may be unsupported.
      </span>
    );
  return (
    <Tag
      controls
      playsInline
      preload="none"
      autoPlay={autoPlay}
      aria-label={label}
      src={uri}
      onError={handleError}
      style={Tag === "video" ? videoStyle : audioStyle}
    />
  );
}
