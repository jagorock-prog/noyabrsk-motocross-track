import * as THREE from 'three';

export async function loadGroundMaterial() {
  const loader = new THREE.TextureLoader();
  const [grass, sand, grassNormal, sandNormal, detail] = await Promise.all(
    ['grass.webp', 'sand.webp', 'grass-normal.webp', 'sand-normal.webp', 'terrain-detail.png?v=full-lap']
      .map(file => loader.loadAsync(`textures/${file}`)),
  );
  for (const texture of [grass, sand, grassNormal, sandNormal]) {
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.anisotropy = 8;
  }
  grass.colorSpace = sand.colorSpace = THREE.SRGBColorSpace;
  detail.flipY = false;
  const version = { value: 1 };
  const ground = new THREE.MeshStandardMaterial({ map: grass, normalMap: grassNormal, roughness: .95 });
  ground.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, {
      sandDiffuse: { value: sand },
      sandNormal: { value: sandNormal },
      trailDetail: { value: detail },
      version,
    });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float sandWeight;
        varying float vSandWeight;
        varying vec2 vTerrainUv;`)
      .replace('#include <uv_vertex>', `#include <uv_vertex>
        vSandWeight = sandWeight;
        vTerrainUv = uv;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D sandDiffuse;
        uniform sampler2D sandNormal;
        uniform sampler2D trailDetail;
        uniform float version;
        varying float vSandWeight;
        varying vec2 vTerrainUv;`)
      .replace('#include <map_fragment>', `
        vec2 metric = vTerrainUv * vec2(379., 524.);
        vec3 detailSample = texture2D(trailDetail, vTerrainUv).rgb;
        float treads = mix(detailSample.r, detailSample.g, version);
        float blend = smoothstep(.08, .83, vSandWeight);
        float far = smoothstep(25., 150., length(vViewPosition));
        vec3 grassAlbedo = mix(texture2D(map, metric / 4.5).rgb,
                              texture2D(map, metric / 16. + vec2(.37, .1)).rgb, .66 * far)
                         * vec3(.87, 1.10, .85);
        vec3 sandAlbedo = texture2D(sandDiffuse, metric / 3.2).rgb * vec3(.99, .87, .73);
        float macro = .90 + .08 * sin(metric.x / 16. + sin(metric.y / 9.))
                          + .06 * sin(metric.y / 22. + metric.x / 13.);
        float shade = 1. - .54 * detailSample.b;
        diffuseColor.rgb *= mix(grassAlbedo, sandAlbedo, blend) * macro * shade
                          * (1. - .29 * treads * blend);`)
      .replace('#include <normal_fragment_maps>', `
        vec3 grassBump = texture2D(normalMap, metric / 4.5).xyz * 2. - 1.;
        vec3 sandBump = texture2D(sandNormal, metric / 3.2).xyz * 2. - 1.;
        vec3 bump = mix(grassBump, sandBump, blend);
        bump.xy *= .70 * (1. - smoothstep(25., 115., length(vViewPosition)));
        normal = normalize(tbn * bump);`);
  };
  return { ground, version };
}
