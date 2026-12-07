// 公开版空桩：独立版不带维护者私有产物目录（见 scripts/lib/public-transform.mjs）。
export const ARTIFACT_CSP = "default-src none"; export class ArtifactLibrary {catalog(){return {schema:1,categories:[],items:[] as Array<{id:string;name:string}>}}version(_id?:string){return null}versionManifest(_id?:string){return null}read(_id?:string,_rel?:string){return null}}
