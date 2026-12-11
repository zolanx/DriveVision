import Image from "next/image";

export function BrandMark({ size = 32 }: { size?: number }) {
  return (
    <Image
      src="/brand/drivevision-app-icon.svg"
      alt=""
      width={size}
      height={size}
      unoptimized
    />
  );
}
