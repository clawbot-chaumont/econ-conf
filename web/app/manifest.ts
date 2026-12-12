import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Econ WIP · Economics Work in Progress",
    short_name: "Econ WIP",
    icons: [
      {
        src: "/icon.png",
        sizes: "96x96",
        type: "image/png",
        purpose: "any",
      },
    ],
  };
}
