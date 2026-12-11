/** @type {import('next').NextConfig} */
const nextConfig = {
  // unpdf reads web-search PDFs on the server; load it from node_modules instead of bundling it.
  serverExternalPackages: ["unpdf"]
};
export default nextConfig;
