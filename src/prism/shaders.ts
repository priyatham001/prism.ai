import * as THREE from 'three';

/**
 * 1. Photorealistic Volumetric Monsoon Storm Sky Backdrop Shader
 * Sculpted directional-lit storm clouds with silver overcast crests, deep charcoal
 * rain bellies, soft slanting rain curtains (virga), subtle natural cloud-to-cloud
 * sheet lightning illumination during the opening storm, and filmic anti-banding grain.
 * Smoothly darkens into a pure obsidian optical darkroom as the prism forms.
 */
export type ShaderQualityMode = 'high' | 'optimized';

export function createMonsoonBackdropMaterial(quality: ShaderQualityMode = 'high'): THREE.ShaderMaterial {
  const isLite = quality === 'optimized';
  return new THREE.ShaderMaterial({
    depthWrite: false,
    depthTest: false,
    uniforms: {
      uTime: { value: 0 },
      uInsideAmount: { value: 0 },
      uStudioDarken: { value: 0 },
      uLightning: { value: 0 },
      uResolution: { value: new THREE.Vector2(1440, 900) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.999, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      ${isLite ? '#define LITE_SHADER 1' : ''}
      precision ${isLite ? 'mediump' : 'highp'} float;

      varying vec2 vUv;
      uniform float uTime;
      uniform float uInsideAmount;
      uniform float uStudioDarken;
      uniform float uLightning;
      uniform vec2 uResolution;

      // Smooth gradient noise (eliminates blocky value-noise artifacts)
      vec2 gradHash(vec2 p) {
        p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
        return -1.0 + 2.0 * fract(sin(p) * 43758.5453123);
      }

      float gnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);

        float a = dot(gradHash(i + vec2(0.0, 0.0)), f - vec2(0.0, 0.0));
        float b = dot(gradHash(i + vec2(1.0, 0.0)), f - vec2(1.0, 0.0));
        float c = dot(gradHash(i + vec2(0.0, 1.0)), f - vec2(0.0, 1.0));
        float d = dot(gradHash(i + vec2(1.0, 1.0)), f - vec2(1.0, 1.0));

        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 0.5 + 0.5;
      }

      float fbm5(vec2 p) {
        float val = 0.0;
        float amp = 0.52;
        mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
        #ifdef LITE_SHADER
          const int OCTAVES = 3;
        #else
          const int OCTAVES = 5;
        #endif
        for (int i = 0; i < OCTAVES; i++) {
          val += amp * gnoise(p);
          p = rot * p * 2.03 + vec2(1.7, 9.2);
          amp *= 0.5;
        }
        return val;
      }

      float cloudDensity(vec2 p, float drift) {
        #ifdef LITE_SHADER
          return fbm5(p * 1.65 + vec2(drift * 0.55, -drift * 0.10)) * 0.96;
        #else
          vec2 q = vec2(
            fbm5(p * 1.15 + vec2(drift * 0.75, 0.12)),
            fbm5(p * 1.15 + vec2(-drift * 0.45, 2.41))
          );
          float base = fbm5(p * 1.75 + 1.15 * q + vec2(drift * 0.55, -drift * 0.10));
          float detail = fbm5(p * 3.85 - 0.75 * q + vec2(drift * 1.15, 0.35));
          return base * 0.72 + detail * 0.34;
        #endif
      }

      float filmGrain(vec2 uv, float t) {
        return fract(sin(dot(uv + fract(t * 0.13), vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
      }

      void main() {
        vec2 uv = vUv;
        float aspect = uResolution.x / max(uResolution.y, 1.0);
        vec2 p = (uv - 0.5) * vec2(aspect, 1.0);

        float r2 = dot(p, p);
        vec2 distortedP = p * (1.0 - r2 * 0.28 * uInsideAmount);
        vec2 distortedUv = uv + (distortedP - p) * 0.48;

        float skyDepth = mix(0.62, 1.48, smoothstep(0.0, 1.0, distortedUv.y));
        vec2 cloudCoord = vec2(distortedP.x * skyDepth, distortedP.y * (1.35 - distortedUv.y * 0.35));
        float drift = uTime * 0.032;

        vec3 horizonMist = vec3(0.055, 0.062, 0.072);
        vec3 midSky = vec3(0.115, 0.126, 0.142);
        vec3 overcastBreak = vec3(0.36, 0.39, 0.43);

        vec3 sky = mix(horizonMist, midSky, smoothstep(0.0, 0.78, distortedUv.y));
        float silverBreak = exp(-length((distortedUv - vec2(0.46, 0.78)) * vec2(1.05, 1.95)) * 1.55);
        sky = mix(sky, overcastBreak, silverBreak * 0.56);

        float dCenter = cloudDensity(cloudCoord, drift);
        #ifdef LITE_SHADER
          float dLight = dCenter * 0.94;
        #else
          float dLight = cloudDensity(cloudCoord + vec2(-0.08, 0.11), drift);
        #endif

        float upperDeck = smoothstep(0.08, 0.92, distortedUv.y);
        float horizonBank = smoothstep(0.15, 0.92, abs(distortedUv.x - 0.5) * 1.42) * 0.35;
        float mask = clamp(upperDeck * 0.94 + horizonBank + 0.14, 0.0, 1.0);

        float shape = smoothstep(0.32, 0.78, dCenter) * mask;
        float slopeLit = clamp((dCenter - dLight) * 3.8 + 0.45, 0.0, 1.0);
        float silverLining = smoothstep(0.36, 0.74, slopeLit) * smoothstep(0.28, 0.92, distortedUv.y);
        float thinEdgeGlow = exp(-pow((dCenter - 0.46) * 4.5, 2.0)) * silverBreak * 0.55;

        vec3 cloudBelly = vec3(0.028, 0.031, 0.037);
        vec3 cloudBody = vec3(0.095, 0.104, 0.116);
        vec3 cloudCrest = vec3(0.56, 0.59, 0.63);

        vec3 cloudCol = mix(cloudBelly, cloudBody, smoothstep(0.26, 0.74, dCenter));
        cloudCol = mix(cloudCol, cloudCrest, silverLining * 0.58 + thinEdgeGlow * 0.45);

        float boltCenter = exp(-length((distortedUv - vec2(0.38, 0.76)) * vec2(1.4, 2.3)) * 2.1);
        float boltScatter = boltCenter * (0.35 + smoothstep(0.35, 0.75, dCenter) * 0.85);
        cloudCol += vec3(0.58, 0.65, 0.76) * boltScatter * uLightning * 0.55;

        vec3 col = mix(sky, cloudCol, clamp(shape * 0.94, 0.0, 0.96));

        #ifndef LITE_SHADER
          vec2 virgaUv = vec2(distortedP.x * 7.5 + distortedP.y * 0.85 + drift * 0.8, distortedP.y * 0.95 + uTime * 0.34);
          float virga = fbm5(virgaUv);
          float virgaMask = smoothstep(0.76, 0.12, distortedUv.y) * smoothstep(0.42, 0.76, virga);
          col = mix(col, vec3(0.21, 0.23, 0.26), virgaMask * 0.16);

          float shaftAngle = distortedP.x * 3.6 + distortedP.y * 0.75;
          float shafts = smoothstep(0.38, 0.78, gnoise(vec2(shaftAngle + drift * 0.4, 1.4))) * silverBreak;
          col += vec3(0.20, 0.22, 0.25) * shafts * 0.14 * (1.0 - uStudioDarken);
        #endif

        if (uInsideAmount > 0.004) {
          float c1 = fbm5(p * 2.8 + vec2(uTime * 0.22, -uTime * 0.16));
          float c2 = fbm5(p * 5.2 - vec2(uTime * 0.19, uTime * 0.14));
          float caustic = pow(smoothstep(0.42, 0.92, 1.0 - abs(c1 - c2) * 3.2), 1.6);
          vec3 liquidInterior = mix(vec3(0.032, 0.038, 0.046), vec3(0.16, 0.185, 0.215), exp(-r2 * 1.15));
          liquidInterior += vec3(0.34, 0.38, 0.43) * caustic * 0.42;
          col = mix(col, liquidInterior, uInsideAmount * 0.84);
        }

        vec3 studioObsidian = mix(
          vec3(0.015, 0.017, 0.021),
          vec3(0.044, 0.048, 0.056),
          smoothstep(0.0, 1.0, uv.y) * 0.65
        );
        studioObsidian += vec3(0.026, 0.029, 0.035) * shape * 0.42;
        col = mix(col, studioObsidian, uStudioDarken);

        float vig = smoothstep(1.52, 0.30, length((uv - 0.5) * vec2(1.12, 1.06)));
        col *= mix(0.52, 1.0, vig);

        #ifndef LITE_SHADER
          col += filmGrain(uv * uResolution, uTime) * 0.011;
        #endif

        gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
      }
    `,
  });
}

/**
 * 2. Volumetric Directional-Lit 3D Storm Cloud & Mist Layer Shader
 * Smooth feathered edges (zero hard plane boundaries) with backlit overcast silver crests
 * and natural dark undersides for real 3D camera parallax depth.
 */
export function createMonsoonCloudPuffMaterial(
  seed: number,
  brightness: number,
  quality: ShaderQualityMode = 'high',
): THREE.ShaderMaterial {
  const isLite = quality === 'optimized';
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    uniforms: {
      uTime: { value: 0 },
      uSeed: { value: seed },
      uBrightness: { value: brightness },
      uOpacity: { value: 0.72 },
      uLightning: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      ${isLite ? '#define LITE_SHADER 1' : ''}
      precision ${isLite ? 'mediump' : 'highp'} float;
      varying vec2 vUv;
      uniform float uTime;
      uniform float uSeed;
      uniform float uBrightness;
      uniform float uOpacity;
      uniform float uLightning;

      vec2 gradHash(vec2 p) {
        p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
        return -1.0 + 2.0 * fract(sin(p) * 43758.5453123);
      }

      float gnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = dot(gradHash(i), f);
        float b = dot(gradHash(i + vec2(1.0, 0.0)), f - vec2(1.0, 0.0));
        float c = dot(gradHash(i + vec2(0.0, 1.0)), f - vec2(0.0, 1.0));
        float d = dot(gradHash(i + vec2(1.0, 1.0)), f - vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 0.5 + 0.5;
      }

      float fbm4(vec2 p) {
        float v = 0.0;
        float a = 0.52;
        mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
        #ifdef LITE_SHADER
          const int OCTAVES = 2;
        #else
          const int OCTAVES = 4;
        #endif
        for (int i = 0; i < OCTAVES; i++) {
          v += a * gnoise(p);
          p = rot * p * 2.04 + vec2(3.1, 1.9);
          a *= 0.5;
        }
        return v;
      }

      void main() {
        vec2 centered = vUv - 0.5;
        float dist = length(centered * vec2(1.05, 1.55));
        float radial = smoothstep(0.49, 0.06, dist);
        if (radial <= 0.001) discard;

        vec2 flow = vec2(uTime * 0.042 + uSeed, uSeed * 0.71);
        float n1 = fbm4(vUv * 2.8 + flow);
        #ifdef LITE_SHADER
          float n2 = n1 * 0.8;
          float nLight = fbm4((vUv + vec2(-0.045, 0.065)) * 2.8 + flow);
        #else
          float n2 = fbm4(vUv * 5.6 - flow * 0.65);
          float nLight = fbm4((vUv + vec2(-0.045, 0.065)) * 2.8 + flow);
        #endif

        float shape = smoothstep(0.22, 0.76, radial * (0.58 + n1 * 0.52 + n2 * 0.24));
        float litSlope = clamp((n1 - nLight) * 3.4 + 0.45, 0.0, 1.0);
        float topRim = litSlope * smoothstep(0.22, 0.92, vUv.y);

        vec3 darkBelly = vec3(0.032, 0.036, 0.043);
        vec3 midCloud = vec3(0.11, 0.12, 0.135) * (0.75 + uBrightness * 0.5);
        vec3 silverCrest = vec3(0.54, 0.58, 0.63) * uBrightness;

        vec3 col = mix(darkBelly, midCloud, smoothstep(0.25, 0.72, n1));
        col = mix(col, silverCrest, topRim * 0.68);
        col += vec3(0.45, 0.52, 0.62) * (0.35 + topRim * 0.65) * uLightning * 0.42;

        float alpha = shape * radial * uOpacity;
        if (alpha < 0.004) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * 3. Identical Liquid-Glass Raindrop Material (InstancedMesh Shader)
 * Matches the exact optical liquid physics of the hero raindrop: clear dark translucent body,
 * bright refractive internal caustic pool at the bottom belly, crisp overcast sky Fresnel rim,
 * and natural depth-of-field fog fade so the identical raindrops look photographic—never plastic.
 */
export function createIdenticalRaindropMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uOpacity: { value: 1.0 },
      uLightning: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vLocalPos;
      varying float vDepthFade;

      void main() {
        #ifdef USE_INSTANCING
          mat4 instModel = modelMatrix * instanceMatrix;
        #else
          mat4 instModel = modelMatrix;
        #endif

        vec4 worldPos = instModel * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vWorldNormal = normalize(mat3(instModel) * normal);
        vLocalPos = position;

        vec4 mvPos = viewMatrix * worldPos;
        float dist = -mvPos.z;
        // Soft natural camera near/far optical depth-of-field envelope
        float nearFade = smoothstep(0.95, 2.5, dist);
        float farFade = 1.0 - smoothstep(10.5, 19.5, dist);
        vDepthFade = nearFade * farFade;

        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;

      uniform float uOpacity;
      uniform float uLightning;

      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vLocalPos;
      varying float vDepthFade;

      void main() {
        if (uOpacity <= 0.004 || vDepthFade <= 0.004) discard;

        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float NdotV = clamp(dot(N, V), 0.0, 1.0);

        // True water Fresnel (IOR 1.333): clear center, bright silver liquid edge
        float fresnel = 0.03 + 0.97 * pow(1.0 - NdotV, 3.2);

        // Two crisp overcast daylight specular pinpoints (upper-left key + subtle rim)
        vec3 L1 = normalize(vec3(-0.52, 0.80, 0.65));
        vec3 L2 = normalize(vec3(0.68, 0.35, 0.64));
        float spec1 = pow(max(dot(N, normalize(L1 + V)), 0.0), 140.0);
        float spec2 = pow(max(dot(N, normalize(L2 + V)), 0.0), 90.0);

        // Macro photography bottom internal caustic refraction inside the water drop
        float lowerBell = smoothstep(0.02, -0.082, vLocalPos.y);
        float caustic = pow(max(0.0, 1.0 - abs(NdotV - 0.54) * 3.1), 2.4) * lowerBell;

        vec3 bodyDark = vec3(0.04, 0.046, 0.055);
        vec3 skyRefl = vec3(0.66, 0.71, 0.77) * (1.0 + uLightning * 0.45);
        vec3 col = mix(bodyDark, skyRefl, fresnel * 0.92);
        col += vec3(0.84, 0.89, 0.95) * caustic * 0.85;
        col += vec3(0.98, 0.99, 1.0) * (spec1 * 1.45 + spec2 * 0.65);

        // Translucent liquid glass alpha: see-through middle, crisp bright rim & caustic
        float alpha = clamp(0.14 + fresnel * 0.68 + caustic * 0.42 + spec1 * 0.85, 0.0, 0.94);
        alpha *= uOpacity * vDepthFade;
        if (alpha < 0.006) discard;

        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * 4. Soft Feathered Motion-Blurred Rain Streak Material (Background Atmospheric Rain)
 * Eliminates harsh rectangular lines — fades gracefully at both tips with wind slant shimmer.
 */
export function createRainStreakMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uOpacity: { value: 0.22 },
      uLightning: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        #ifdef USE_INSTANCING
          vec4 mvPos = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        #else
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        #endif
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec2 vUv;
      uniform float uOpacity;
      uniform float uLightning;

      void main() {
        // Tapered rain motion blur: brightest near lower head, gently trailing upward
        float xFade = exp(-pow((vUv.x - 0.5) * 4.2, 2.0));
        float yHead = smoothstep(0.0, 0.16, vUv.y);
        float yTail = smoothstep(1.0, 0.12, vUv.y);
        float alpha = xFade * yHead * yTail * uOpacity * (1.0 + uLightning * 0.65);
        if (alpha < 0.003) discard;
        vec3 col = vec3(0.76, 0.81, 0.88);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * 5. Photorealistic Water-Droplet-to-Optical-Glass-Prism Morph Shader (DoubleSide)
 * Physically transitions:
 *  - Pure transparent liquid water (IOR 1.333, organic surface-tension wobble, bottom caustic lens)
 *  -> Crystalline facet ridges crystallizing smoothly across the surface
 *  -> Precision BK7 triangular optical glass prism (IOR 1.56, sharp studio bevel speculars,
 *     white entry flare, internal refracted ray, and crisp 7-color dispersion at right exit face)
 */
export function createDropletPrismMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: true,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uMorph: { value: 0 },
      uTeardrop: { value: 1.0 },
      uWobble: { value: 0.42 },
      uFacetLines: { value: 0 },
      uStudioDarken: { value: 0 },
      uInsideFactor: { value: 0 },
      uBeamCharge: { value: 0 },
      uDispersion: { value: 0 },
      uPulseGlow: { value: 0 },
      uLightning: { value: 0 },
      uAlpha: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aPrismPosition;
      attribute vec3 aFacetNormal;
      attribute float aEdgeDist;
      attribute float aCrystalPhase;
      attribute float aIsBevel;

      uniform float uTime;
      uniform float uMorph;
      uniform float uTeardrop;
      uniform float uWobble;

      varying vec3 vWorldPos;
      varying vec3 vSmoothNormal;
      varying vec3 vFacetNormal;
      varying vec3 vLocalPos;
      varying float vEdgeDist;
      varying float vLocalMorph;
      varying float vIsBevel;

      void main() {
        // Organic crystallization wave sweeping across edges & faces
        float localM = clamp((uMorph * 1.28) - (aCrystalPhase * 0.28), 0.0, 1.0);
        localM = localM * localM * localM * (localM * (localM * 6.0 - 15.0) + 10.0);
        vLocalMorph = localM;

        // 1. Natural falling teardrop profile matching the identical raindrop field
        vec3 dropPos = position;
        float yNorm = clamp((dropPos.y / 0.68) * 0.5 + 0.5, 0.0, 1.0);
        float upperTaper = pow(yNorm, 2.25) * uTeardrop;
        dropPos.x *= 1.0 - upperTaper * 0.58 + (1.0 - yNorm) * 0.07 * uTeardrop;
        dropPos.z *= 1.0 - upperTaper * 0.58 + (1.0 - yNorm) * 0.07 * uTeardrop;
        dropPos.y += upperTaper * 0.44;

        // Hydrodynamic surface-tension capillary oscillations (smoothly damp to zero as glass forms)
        float liquidMask = (1.0 - localM) * uWobble;
        float ripple = sin(uTime * 3.8 + dropPos.y * 5.0 + dropPos.z * 2.4) * 0.019
                     + cos(uTime * 2.9 + dropPos.x * 4.5 - dropPos.y * 2.1) * 0.013;
        dropPos += normalize(position) * ripple * liquidMask;

        // 2. Continuous vertex morph from liquid raindrop -> sharp optical glass prism
        vec3 morphedPos = mix(dropPos, aPrismPosition, localM);

        vec4 worldPosition = modelMatrix * vec4(morphedPos, 1.0);
        vWorldPos = worldPosition.xyz;
        vLocalPos = morphedPos;

        mat3 worldNormalMat = mat3(modelMatrix);
        vSmoothNormal = normalize(worldNormalMat * normal);
        vFacetNormal = normalize(worldNormalMat * aFacetNormal);
        vEdgeDist = aEdgeDist;
        vIsBevel = aIsBevel;

        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;

      uniform float uTime;
      uniform float uMorph;
      uniform float uFacetLines;
      uniform float uStudioDarken;
      uniform float uInsideFactor;
      uniform float uBeamCharge;
      uniform float uDispersion;
      uniform float uPulseGlow;
      uniform float uLightning;
      uniform float uAlpha;

      varying vec3 vWorldPos;
      varying vec3 vSmoothNormal;
      varying vec3 vFacetNormal;
      varying vec3 vLocalPos;
      varying float vEdgeDist;
      varying float vLocalMorph;
      varying float vIsBevel;

      vec3 spectralColor(float t) {
        t = clamp(t, 0.0, 1.0);
        vec3 c0 = vec3(0.96, 0.17, 0.17); // Red (top)
        vec3 c1 = vec3(0.98, 0.45, 0.09); // Orange
        vec3 c2 = vec3(0.98, 0.78, 0.10); // Yellow
        vec3 c3 = vec3(0.14, 0.82, 0.38); // Green
        vec3 c4 = vec3(0.18, 0.56, 0.98); // Blue
        vec3 c5 = vec3(0.39, 0.37, 0.96); // Indigo
        vec3 c6 = vec3(0.66, 0.31, 0.97); // Violet (bottom)

        float s = t * 6.0;
        if (s < 1.0) return mix(c0, c1, s);
        if (s < 2.0) return mix(c1, c2, s - 1.0);
        if (s < 3.0) return mix(c2, c3, s - 2.0);
        if (s < 4.0) return mix(c3, c4, s - 3.0);
        if (s < 5.0) return mix(c4, c5, s - 4.0);
        return mix(c5, c6, s - 5.0);
      }

      // Natural overcast storm sky + dark optical lab softbox reflection environment
      vec3 sampleNaturalEnv(vec3 dir, float studioDarken) {
        float y = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);

        vec3 groundDark = vec3(0.032, 0.036, 0.042);
        vec3 horizonGrey = vec3(0.22, 0.24, 0.27);
        vec3 overcastZenith = vec3(0.76, 0.80, 0.85) * (1.0 + uLightning * 0.35);

        vec3 overcastEnv = mix(groundDark, horizonGrey, smoothstep(0.18, 0.54, y));
        overcastEnv = mix(overcastEnv, overcastZenith, smoothstep(0.54, 0.96, y));

        vec3 labEnv = mix(vec3(0.015, 0.017, 0.022), vec3(0.12, 0.13, 0.145), smoothstep(0.22, 0.95, y));
        vec3 env = mix(overcastEnv, labEnv, studioDarken);

        // Crisp overhead & side photographic softbox strips with gentle dynamic light movement
        float shift = sin(uTime * 0.65) * 0.06;
        float keySoftbox = pow(max(0.0, dot(dir, normalize(vec3(-0.52 + shift, 0.78, 0.40)))), 34.0);
        float rimSoftbox = pow(max(0.0, dot(dir, normalize(vec3(0.68 - shift, 0.40, 0.60)))), 48.0);
        float edgeStrip = pow(max(0.0, dot(dir, normalize(vec3(-0.84, -0.08 + shift * 0.5, 0.54)))), 26.0);

        env += vec3(0.96, 0.98, 1.0) * (keySoftbox * 1.48 + rimSoftbox * 1.2);
        env += vec3(0.80, 0.84, 0.88) * edgeStrip * 0.62;
        return env;
      }

      void main() {
        vec3 V = normalize(cameraPosition - vWorldPos);

        vec3 geoCross = cross(dFdx(vWorldPos), dFdy(vWorldPos));
        vec3 geoFlatN = length(geoCross) > 1e-6 ? normalize(geoCross) : vFacetNormal;

        float facetBlend = smoothstep(0.14, 0.88, vLocalMorph);
        vec3 glassN = normalize(mix(vFacetNormal, geoFlatN, 0.64));
        vec3 N = normalize(mix(vSmoothNormal, glassN, facetBlend));

        bool isInsideWall = !gl_FrontFacing;
        if (dot(N, V) < 0.0) N = -N;

        float NdotV = clamp(dot(N, V), 0.0, 1.0);
        float F0 = mix(0.032, 0.115, vLocalMorph);
        float fresnel = F0 + (1.0 - F0) * pow(1.0 - NdotV, mix(3.6, 2.5, vLocalMorph));

        vec3 R = reflect(-V, N);
        vec3 envRefl = sampleNaturalEnv(R, uStudioDarken);

        // Physical refraction: water IOR 1.333 -> optical flint/BK7 glass IOR 1.56
        float etaBase = mix(1.0 / 1.333, 1.0 / 1.56, vLocalMorph);
        float dispSpread = mix(0.004, 0.020 + uDispersion * 0.042 + uPulseGlow * 0.015, vLocalMorph);
        vec3 refrR = refract(-V, N, etaBase - dispSpread);
        vec3 refrG = refract(-V, N, etaBase);
        vec3 refrB = refract(-V, N, etaBase + dispSpread);

        vec3 envRefr = vec3(
          sampleNaturalEnv(refrR, uStudioDarken).r,
          sampleNaturalEnv(refrG, uStudioDarken).g,
          sampleNaturalEnv(refrB, uStudioDarken).b
        );

        // Macro water internal caustic pool near droplet belly
        float lowerCaustic = pow(max(0.0, 1.0 - abs(NdotV - 0.56) * 3.3), 2.6)
                           * smoothstep(0.22, -0.58, vLocalPos.y)
                           * (1.0 - vLocalMorph);
        vec3 waterBody = mix(vec3(0.022, 0.026, 0.032), envRefr * 0.84, 0.66);
        waterBody += vec3(0.76, 0.81, 0.86) * lowerCaustic * (0.72 + uInsideFactor * 0.25);

        // Living internal refraction caustics inside the optical prism
        float causticFlowA = sin(vLocalPos.x * 7.5 - uTime * 1.45 + vLocalPos.y * 4.2);
        float causticFlowB = cos(vLocalPos.y * 8.2 + uTime * 1.15 - vLocalPos.z * 5.4);
        float internalCaustic = pow(clamp(0.5 + 0.5 * causticFlowA * causticFlowB, 0.0, 1.0), 3.0) * vLocalMorph * uDispersion;

        // Crystal-clear optical glass interior
        vec3 glassBody = mix(vec3(0.014, 0.017, 0.022), envRefr * 0.82, 0.60);
        glassBody += vec3(0.86, 0.91, 0.98) * internalCaustic * (0.14 + uPulseGlow * 0.26);
        vec3 bodyColor = mix(waterBody, glassBody, vLocalMorph);

        // Razor-sharp studio specular glints with gentle movement
        vec3 L1 = normalize(vec3(-0.55 + sin(uTime * 0.5) * 0.05, 0.80, 0.68));
        vec3 L2 = normalize(vec3(0.72, 0.36 + cos(uTime * 0.45) * 0.04, 0.66));
        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        float specPow = mix(130.0, 260.0, vLocalMorph);
        float spec1 = pow(max(dot(N, H1), 0.0), specPow);
        float spec2 = pow(max(dot(N, H2), 0.0), specPow * 0.85);

        // Crystalline edge formation + polished optical bevel glints
        float edgeCrease = 1.0 - smoothstep(0.0, 0.16, vEdgeDist);
        float edgeSharp = 1.0 - smoothstep(0.0, 0.082, vEdgeDist);
        float shimmerWave = 0.84 + 0.16 * sin(uTime * 1.65 + vLocalPos.y * 3.8 + vLocalPos.x * 2.4);
        vec3 creaseHighlight = vec3(0.90, 0.93, 0.96) * edgeCrease * uFacetLines * 0.58;

        float bevelReflect = vIsBevel * (0.46 + fresnel * 1.42) * vLocalMorph * shimmerWave;
        vec3 glassRimCol = vec3(0.95, 0.97, 1.0) * (edgeSharp * 0.82 + bevelReflect * 0.68) * vLocalMorph;

        // Crisp white beam entry impact flare on the left incident glass face
        float entryDist = length(vLocalPos.xy - vec2(-0.46, 0.02));
        float entryFlare = exp(-entryDist * entryDist * 14.0) * uBeamCharge * (1.0 + uPulseGlow * 0.55);

        // Physical spectral dispersion blooming along the right exit glass face
        float rightExitMask = smoothstep(0.06, 0.60, vLocalPos.x) * (1.0 - smoothstep(0.32, 0.78, abs(vLocalPos.y)));
        float spectrumCoord = clamp(0.5 - vLocalPos.y * 0.92, 0.0, 1.0);
        vec3 exitSpectrum = spectralColor(spectrumCoord);

        // Internal white-to-spectrum light ray visible inside the clear glass volume
        float beamPathY = vLocalPos.y - (vLocalPos.x * 0.05 - 0.02);
        float internalRay = exp(-beamPathY * beamPathY * 24.0) * uBeamCharge;
        vec3 internalRayCol = mix(vec3(1.0), exitSpectrum, smoothstep(-0.16, 0.48, vLocalPos.x));
        internalRayCol = mix(internalRayCol, vec3(1.0), uPulseGlow * 0.62);

        // Stage B internal core pulse inside the prism
        float corePulse = exp(-dot(vLocalPos.xy, vLocalPos.xy) * 3.8) * uPulseGlow * vLocalMorph;

        vec3 finalCol = mix(bodyColor, envRefl, clamp(fresnel * 0.94, 0.0, 0.96));
        finalCol += vec3(0.99, 0.995, 1.0) * (spec1 * 1.6 + spec2 * 1.0);
        finalCol += creaseHighlight;
        finalCol += glassRimCol * (1.0 + uPulseGlow * 0.35);
        finalCol += vec3(1.0, 0.99, 0.98) * entryFlare * 0.95;
        finalCol += exitSpectrum * (rightExitMask * (edgeSharp * 0.88 + fresnel * 0.62)) * uDispersion * (0.88 + internalCaustic * 0.28);
        finalCol += internalRayCol * internalRay * (0.78 + uPulseGlow * 0.55);
        finalCol += vec3(0.96, 0.98, 1.0) * corePulse * 0.72;

        float baseAlpha = isInsideWall
          ? mix(0.22, 0.20, vLocalMorph)
          : mix(0.34, 0.24, vLocalMorph);
        float opticalAlpha = clamp(
          baseAlpha + fresnel * 0.74 + edgeSharp * 0.58 * vLocalMorph + edgeCrease * uFacetLines * 0.28 + internalRay * 0.42 + entryFlare * 0.45 + corePulse * 0.28,
          0.0,
          0.98
        ) * uAlpha;

        gl_FragColor = vec4(finalCol, opticalAlpha);
      }
    `,
  });
}

/**
 * 6. Silky Refractive Liquid Meniscus Portal Shader (Scene 3 droplet surface transition)
 * Soft, fluid curved-water lens refraction with subtle optical chromatic edge dispersion
 * (zero harsh circular sonar ring).
 */
export function createMeniscusPortalMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.NormalBlending,
    uniforms: {
      uTime: { value: 0 },
      uWaveProgress: { value: 0 },
      uIntensity: { value: 0 },
      uSubmergedRim: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec2 vUv;
      uniform float uTime;
      uniform float uWaveProgress;
      uniform float uIntensity;
      uniform float uSubmergedRim;

      void main() {
        if (uIntensity <= 0.002 && uSubmergedRim <= 0.002) discard;

        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        float angle = atan(p.y, p.x);

        // Organic liquid meniscus wave sweeping gently outward from screen center
        float waveR = mix(0.05, 1.65, uWaveProgress);
        float organic = sin(angle * 4.0 + uTime * 2.8) * 0.025 + cos(angle * 7.0 - uTime * 2.1) * 0.012;
        float dR = (r + organic) - waveR;

        // Soft broad optical refraction envelope with subtle R/G/B chromatic separation
        float bandR = exp(-pow((dR - 0.03) * 4.8, 2.0));
        float bandG = exp(-pow(dR * 4.8, 2.0));
        float bandB = exp(-pow((dR + 0.03) * 4.8, 2.0));
        vec3 chromaticWave = vec3(bandR * 0.88, bandG * 0.92, bandB * 0.98);

        float lensBloom = exp(-r * r * 1.9) * sin(uWaveProgress * 3.14159265) * 0.20;
        float peripheralLens = smoothstep(0.52, 1.42, r);

        vec3 col = chromaticWave * 0.42 * uIntensity
                 + vec3(0.78, 0.83, 0.89) * lensBloom * uIntensity
                 + vec3(0.45, 0.50, 0.56) * peripheralLens * uSubmergedRim * 0.24;

        float alpha = clamp(
          (bandG * 0.30 + lensBloom) * uIntensity + peripheralLens * uSubmergedRim * 0.20,
          0.0,
          0.55
        );
        if (alpha < 0.003) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * 7. Volumetric Optical Light Beam Shader (White Incident Beam + 7 Spectral Beams)
 * Crisp collimated laser-like optical core with gentle flowing atmospheric caustic shimmer,
 * natural volumetric scattering halo, and smooth head/tail arrival.
 */
export function createOpticalBeamMaterial(
  color: THREE.Color,
  isWhiteBeam = false,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: color.clone() },
      uProgress: { value: 0 },
      uIntensity: { value: 1.0 },
      uIsWhite: { value: isWhiteBeam ? 1.0 : 0.0 },
      uWhiteWave: { value: -0.25 },
      uPulseBoost: { value: 0.0 },
      uCodeLine: { value: 0.0 },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec2 vUv;
      uniform vec3 uColor;
      uniform float uProgress;
      uniform float uIntensity;
      uniform float uIsWhite;
      uniform float uWhiteWave;
      uniform float uPulseBoost;
      uniform float uCodeLine;
      uniform float uTime;

      void main() {
        if (uProgress <= 0.001 || uIntensity <= 0.001) discard;

        float headEdge = 1.0 - smoothstep(max(0.0, uProgress - 0.08), uProgress + 0.015, vUv.x);
        if (headEdge <= 0.001) discard;

        // Subtle bright wavefront pulse right at the leading tip as the beam travels outward
        float tipPulse = exp(-pow((vUv.x - uProgress) * 18.0, 2.0)) * (1.0 - smoothstep(0.88, 1.0, uProgress));

        // Optical beam divergence smoothly transitions into razor-thin code-like lines during Stage E
        float normalSpread = mix(0.38, mix(1.16, 0.72, uIsWhite), vUv.x);
        float codeSpread = mix(0.075, 0.095, vUv.x);
        float spread = mix(normalSpread, codeSpread, uCodeLine);
        float d = abs(vUv.y - 0.5) * 2.0 / max(spread, 0.04);

        // Living travelling highlights & subtle optical caustics along the beam
        float flowA = 0.88 + 0.12 * sin(vUv.x * 16.0 - uTime * 2.4 + (vUv.y - 0.5) * 5.0);
        float travelSpark = exp(-pow(fract(vUv.x * 1.45 - uTime * 0.28) - 0.5, 2.0) * 55.0) * 0.34;
        float codePulse = 1.0 + uCodeLine * (0.22 * sin(vUv.x * 38.0 - uTime * 3.8));

        // Stage B-C travelling pure white activation wavefront from prism outward
        float whiteWaveDist = vUv.x - uWhiteWave;
        float whiteWaveMask = exp(-whiteWaveDist * whiteWaveDist * 75.0) * step(-0.15, uWhiteWave) * (1.0 - smoothstep(1.05, 1.25, uWhiteWave));

        float core = exp(-d * d * mix(mix(22.0, 34.0, uIsWhite), 42.0, uCodeLine));
        float midGlow = exp(-d * d * mix(mix(6.5, 10.0, uIsWhite), 14.0, uCodeLine));
        float softScatter = exp(-d * d * mix(2.2, 4.0, uIsWhite)) * (1.0 - uCodeLine * 0.72);

        float startFade = smoothstep(0.0, 0.02, vUv.x);
        float farFade = mix(1.0 - smoothstep(0.72, 1.0, vUv.x), 1.0, max(uIsWhite * 0.85, uCodeLine * 0.6));

        vec3 coreColor = mix(uColor, vec3(1.0), clamp(mix(0.38, 0.98, uIsWhite) + whiteWaveMask * 0.62, 0.0, 1.0));
        float boostMult = 1.0 + uPulseBoost * 0.42;

        vec3 col = coreColor * core * (1.22 + tipPulse * 0.55 + travelSpark + whiteWaveMask * 1.15) * boostMult * codePulse
                 + mix(uColor, vec3(1.0), whiteWaveMask * 0.68) * midGlow * (0.58 + uPulseBoost * 0.25) * flowA
                 + uColor * softScatter * 0.26 * flowA;

        float alpha = (core * 0.94 + midGlow * 0.44 + softScatter * 0.22 + whiteWaveMask * core * 0.55)
                    * headEdge * startFade * farFade * uIntensity;
        if (alpha < 0.002) discard;

        gl_FragColor = vec4(col * alpha, alpha);
      }
    `,
  });
}

/**
 * 8. Subtle Atmospheric Dust Motes Suspended Inside the Optical Beams (Scenes 5-8)
 * Pure physical realism—tiny sunlit motes catching the 7 dispersed beam colors as they drift.
 */
export function createLightDustMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
      uPixelRatio: { value: 1 },
    },
    vertexShader: /* glsl */ `
      attribute float aSize;
      attribute float aPhase;
      attribute vec3 aColor;

      uniform float uTime;
      uniform float uPixelRatio;

      varying vec3 vColor;
      varying float vTwinkle;

      void main() {
        vec3 pos = position;
        pos.x += sin(uTime * 0.35 + aPhase) * 0.14;
        pos.y += cos(uTime * 0.28 + aPhase * 1.37) * 0.10;

        vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
        gl_Position = projectionMatrix * mvPos;
        gl_PointSize = clamp((aSize * 26.0 * uPixelRatio) / max(-mvPos.z, 1.0), 1.2, 6.0);

        vColor = aColor;
        vTwinkle = 0.55 + 0.45 * sin(uTime * 1.8 + aPhase * 2.3);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uOpacity;
      varying vec3 vColor;
      varying float vTwinkle;

      void main() {
        if (uOpacity <= 0.004) discard;
        float d = length(gl_PointCoord - 0.5) * 2.0;
        float soft = exp(-d * d * 4.2) * smoothstep(1.0, 0.4, d);
        float alpha = soft * vTwinkle * uOpacity;
        if (alpha < 0.004) discard;
        gl_FragColor = vec4(mix(vColor, vec3(1.0), 0.35), alpha);
      }
    `,
  });
}
