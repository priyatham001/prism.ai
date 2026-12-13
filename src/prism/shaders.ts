import * as THREE from 'three';

/**
 * 1. Volumetric Storm Cloud & Lightning Backdrop Shader
 * Deep dark navy-blue and purple sky with volumetric drifting clouds, subtle pink
 * rim lighting, internal lightning illumination, and underwater interior mood tint
 * when the camera travels inside the raindrop.
 */
export function createCloudBackdropMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    depthWrite: false,
    depthTest: false,
    uniforms: {
      uTime: { value: 0 },
      uLightning: { value: 0 },
      uLightningPos: { value: new THREE.Vector2(0.45, 0.78) },
      uPrismGlow: { value: 0 },
      uPrismUv: { value: new THREE.Vector2(0.44, 0.52) },
      uInsideAmount: { value: 0 },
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
      precision highp float;

      varying vec2 vUv;
      uniform float uTime;
      uniform float uLightning;
      uniform vec2 uLightningPos;
      uniform float uPrismGlow;
      uniform vec2 uPrismUv;
      uniform float uInsideAmount;
      uniform vec2 uResolution;

      float hash(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash(i);
        float b = hash(i + vec2(1.0, 0.0));
        float c = hash(i + vec2(0.0, 1.0));
        float d = hash(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float fbm(vec2 p) {
        float val = 0.0;
        float amp = 0.52;
        mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
        for (int i = 0; i < 5; i++) {
          val += amp * noise(p);
          p = rot * p * 2.04 + vec2(1.7, 9.2);
          amp *= 0.5;
        }
        return val;
      }

      void main() {
        vec2 uv = vUv;
        float aspect = uResolution.x / max(uResolution.y, 1.0);
        vec2 p = (uv - 0.5) * vec2(aspect, 1.0);

        // Subtle barrel-lens refraction distortion of the background when camera is inside the water droplet
        float r2 = dot(p, p);
        vec2 distortedP = p * (1.0 - r2 * 0.24 * uInsideAmount);
        vec2 distortedUv = uv + (distortedP - p) * 0.45;

        // Deep cinematic dark navy-blue and mystic purple night sky
        vec3 deepNavy = vec3(0.014, 0.022, 0.064);
        vec3 midIndigo = vec3(0.038, 0.056, 0.155);
        vec3 upperViolet = vec3(0.095, 0.046, 0.205);
        vec3 col = mix(deepNavy, midIndigo, smoothstep(0.0, 0.72, distortedUv.y));
        col = mix(col, upperViolet, smoothstep(0.42, 1.0, distortedUv.y) * 0.7);

        // Subtle starlight dust
        float skyDust = pow(hash(floor(uv * vec2(260.0, 160.0))), 24.0) * smoothstep(0.55, 0.98, uv.y) * (1.0 - uInsideAmount);
        col += vec3(0.55, 0.72, 1.0) * skyDust * 0.35;

        // Multi-layer drifting volumetric storm clouds
        float drift = uTime * 0.038;
        vec2 q = vec2(fbm(distortedP * 1.45 + vec2(drift, 0.12)), fbm(distortedP * 1.45 + vec2(-drift * 0.6, 2.4)));
        float cloudMain = fbm(distortedP * 2.1 + 1.35 * q + vec2(drift * 0.7, -drift * 0.2));
        float cloudDetail = fbm(distortedP * 4.2 - q * 0.9 + vec2(drift * 1.15, 0.5));

        float upperCanopy = smoothstep(0.28, 0.94, distortedUv.y);
        float sideBanks = smoothstep(0.18, 0.92, abs(distortedUv.x - 0.5) * 1.55);
        float cloudMask = clamp(upperCanopy * 0.92 + sideBanks * 0.34 + (1.0 - smoothstep(0.0, 0.35, distortedUv.y)) * 0.24, 0.0, 1.0);

        float density = smoothstep(0.32, 0.78, cloudMain * 0.75 + cloudDetail * 0.32) * cloudMask;
        float ridge = smoothstep(0.42, 0.82, cloudDetail) * density;

        vec3 cloudShadow = vec3(0.026, 0.034, 0.098);
        vec3 royalBlue = vec3(0.12, 0.38, 0.85);
        vec3 mysticPurple = vec3(0.46, 0.18, 0.82);
        vec3 subtlePink = vec3(0.76, 0.22, 0.58);

        float lrMix = smoothstep(0.15, 0.85, distortedUv.x + (q.x - 0.5) * 0.28);
        vec3 rimTint = mix(royalBlue, mysticPurple, lrMix);
        rimTint = mix(rimTint, subtlePink, smoothstep(0.55, 0.95, distortedUv.x) * smoothstep(0.45, 0.95, distortedUv.y) * 0.65);

        vec3 cloudColor = mix(cloudShadow, rimTint * 0.56, ridge * 0.88);
        cloudColor += rimTint * pow(ridge, 2.2) * 0.44;

        // Lightning internal cloud illumination
        float distL = length((uv - uLightningPos) * vec2(aspect, 1.0));
        float lightningFalloff = exp(-distL * 2.55) * uLightning;
        vec3 lightningTint = mix(vec3(0.68, 0.82, 1.0), vec3(0.88, 0.62, 1.0), 0.38);
        cloudColor += lightningTint * lightningFalloff * (0.45 + density * 1.45);
        col += lightningTint * exp(-distL * 4.2) * uLightning * 0.28;

        col = mix(col, cloudColor, clamp(density * 0.94, 0.0, 0.95));

        // Inside-droplet deep liquid optical caustic ambience
        if (uInsideAmount > 0.005) {
          float caust1 = fbm(p * 3.6 + vec2(uTime * 0.22, -uTime * 0.18));
          float caust2 = fbm(p * 6.4 - vec2(uTime * 0.28, uTime * 0.14));
          float causticWeb = pow(smoothstep(0.46, 0.88, 1.0 - abs(caust1 - caust2) * 3.1), 2.2);
          vec3 submergedBase = mix(vec3(0.018, 0.065, 0.165), vec3(0.065, 0.155, 0.36), exp(-r2 * 1.4));
          vec3 causticCol = mix(vec3(0.32, 0.74, 1.0), vec3(0.78, 0.92, 1.0), causticWeb) * causticWeb * 0.45;
          col = mix(col, submergedBase + causticCol, uInsideAmount * 0.86);
        }

        // Subtle atmospheric volumetric aura around the crystal prism when active
        float distP = length((uv - uPrismUv) * vec2(aspect, 1.0));
        vec3 prismAura = mix(vec3(0.18, 0.44, 0.98), vec3(0.64, 0.32, 0.98), uv.x);
        col += prismAura * exp(-distP * 3.0) * uPrismGlow * 0.26;

        // Soft cinematic vignette
        float vig = smoothstep(1.42, 0.32, length((uv - 0.5) * vec2(1.18, 1.05)));
        col *= mix(0.52, 1.0, vig);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/**
 * 2. 3D Volumetric Cloud Puff Layer Material
 */
export function createCloudPuffMaterial(seed: number, tint: THREE.Color): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    uniforms: {
      uTime: { value: 0 },
      uSeed: { value: seed },
      uTint: { value: tint.clone() },
      uLightning: { value: 0 },
      uOpacity: { value: 0.72 },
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
      uniform float uSeed;
      uniform vec3 uTint;
      uniform float uLightning;
      uniform float uOpacity;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        for (int i = 0; i < 4; i++) {
          v += a * noise(p);
          p = p * 2.05 + vec2(3.1, 1.9);
          a *= 0.5;
        }
        return v;
      }

      void main() {
        vec2 centered = vUv - 0.5;
        float radial = smoothstep(0.5, 0.08, length(centered * vec2(1.0, 1.45)));
        float n1 = fbm(vUv * 3.4 + vec2(uTime * 0.05 + uSeed, uSeed * 0.7));
        float n2 = fbm(vUv * 6.5 - vec2(uTime * 0.08, -uSeed));

        float shape = smoothstep(0.26, 0.72, radial * (0.65 + n1 * 0.65));
        float edgeGlow = smoothstep(0.35, 0.85, n2) * smoothstep(0.15, 0.9, vUv.y);

        vec3 baseCol = vec3(0.032, 0.042, 0.115);
        vec3 col = mix(baseCol, uTint, edgeGlow * 0.65 + 0.15);
        col += vec3(0.75, 0.84, 1.0) * uLightning * (0.25 + edgeGlow * 0.95);

        float alpha = shape * uOpacity;
        if (alpha < 0.005) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * 3. Hero Water-Droplet-to-Crystal-Prism Optical Morph Shader (DoubleSide)
 * Seamlessly supports BOTH exterior macro viewing AND interior submerged viewing
 * after the camera travels through the curved liquid surface into the droplet!
 */
export function createDropletPrismMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: true,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      /** 0.0 = liquid water droplet, 1.0 = faceted triangular crystal prism */
      uMorph: { value: 0 },
      /** 0.0 = spherical, 1.0 = elongated falling teardrop shape */
      uTeardrop: { value: 1.0 },
      /** Hydrodynamic liquid oscillation strength */
      uWobble: { value: 0.45 },
      /** Subtle white reflection glint in Scene 1 establishing shot */
      uWhiteGlint: { value: 0 },
      /** 0..1 when camera is inside the water droplet / emerging crystal */
      uInsideFactor: { value: 0 },
      /** 0..1 internal white-blue crystallization energy during Scene 4 */
      uCrystalEnergy: { value: 0 },
      /** 0..1 glowing geometric facet lattice lines during Scene 4 */
      uFacetLines: { value: 0 },
      /** 0..1 internal rainbow dispersion reflections */
      uDispersion: { value: 0 },
      /** 0..1 internal light shaft charge when white beam strikes */
      uBeamCharge: { value: 0 },
      /** 0..1 momentary impact flash peak */
      uImpactFlash: { value: 0 },
      /** Lightning reflection boost */
      uLightning: { value: 0 },
      /** Overall opacity */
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
      uniform float uCrystalEnergy;

      varying vec3 vWorldPos;
      varying vec3 vSmoothNormal;
      varying vec3 vFacetNormal;
      varying vec3 vLocalPos;
      varying float vEdgeDist;
      varying float vLocalMorph;
      varying float vIsBevel;

      void main() {
        // Organic staggered crystallization wave so triangular facets visibly form across the liquid wall
        float localM = clamp((uMorph * 1.32) - (aCrystalPhase * 0.32), 0.0, 1.0);
        localM = localM * localM * (3.0 - 2.0 * localM);
        vLocalMorph = localM;

        // 1. Natural liquid droplet with surface tension teardrop profile
        vec3 dropPos = position;
        float yNorm = clamp((dropPos.y / 0.72) * 0.5 + 0.5, 0.0, 1.0);

        float upperTaper = pow(yNorm, 2.35) * uTeardrop;
        dropPos.x *= 1.0 - upperTaper * 0.62 + (1.0 - yNorm) * 0.08 * uTeardrop;
        dropPos.z *= 1.0 - upperTaper * 0.62 + (1.0 - yNorm) * 0.08 * uTeardrop;
        dropPos.y += upperTaper * 0.48;

        // Liquid surface-tension waves (slow & lush in macro view, freezing to crystal stillness)
        float liquidMask = (1.0 - localM) * uWobble;
        float ripple = sin(uTime * 4.4 + dropPos.y * 4.8 + dropPos.z * 2.5) * 0.028
                     + cos(uTime * 3.2 + dropPos.x * 5.2 - dropPos.y * 2.1) * 0.016;
        dropPos += normalize(position) * ripple * liquidMask;

        // Crystalline harmonic shimmer along the active transformation front
        float frontier = sin(localM * 3.14159265) * uCrystalEnergy;
        dropPos += aFacetNormal * sin(uTime * 16.0 + aCrystalPhase * 22.0) * 0.009 * frontier;

        // 2. Continuous vertex morph from water droplet -> faceted crystal prism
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
      uniform float uWhiteGlint;
      uniform float uInsideFactor;
      uniform float uCrystalEnergy;
      uniform float uFacetLines;
      uniform float uDispersion;
      uniform float uBeamCharge;
      uniform float uImpactFlash;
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
        vec3 c0 = vec3(1.00, 0.18, 0.30); // Red
        vec3 c1 = vec3(1.00, 0.50, 0.12); // Orange
        vec3 c2 = vec3(1.00, 0.86, 0.20); // Yellow
        vec3 c3 = vec3(0.16, 0.90, 0.48); // Green
        vec3 c4 = vec3(0.18, 0.66, 1.00); // Blue
        vec3 c5 = vec3(0.39, 0.40, 0.98); // Indigo
        vec3 c6 = vec3(0.75, 0.34, 1.00); // Violet

        float s = t * 6.0;
        if (s < 1.0) return mix(c0, c1, s);
        if (s < 2.0) return mix(c1, c2, s - 1.0);
        if (s < 3.0) return mix(c2, c3, s - 2.0);
        if (s < 4.0) return mix(c3, c4, s - 3.0);
        if (s < 5.0) return mix(c4, c5, s - 4.0);
        return mix(c5, c6, s - 5.0);
      }

      vec3 sampleStormEnv(vec3 dir, float lightning) {
        float y = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
        float x = clamp(dir.x * 0.5 + 0.5, 0.0, 1.0);

        vec3 bottomCol = vec3(0.02, 0.045, 0.12);
        vec3 midCol = mix(vec3(0.11, 0.34, 0.78), vec3(0.46, 0.18, 0.80), x);
        vec3 topCol = mix(vec3(0.26, 0.58, 0.98), vec3(0.76, 0.28, 0.68), smoothstep(0.35, 0.9, x));

        vec3 env = mix(bottomCol, midCol, smoothstep(0.12, 0.55, y));
        env = mix(env, topCol, smoothstep(0.55, 0.95, y));

        float softbox1 = pow(max(0.0, dot(dir, normalize(vec3(-0.55, 0.72, 0.42)))), 26.0);
        float softbox2 = pow(max(0.0, dot(dir, normalize(vec3(0.68, 0.45, 0.58)))), 40.0);
        float rimStrip = pow(max(0.0, dot(dir, normalize(vec3(-0.85, -0.15, 0.50)))), 18.0);

        env += vec3(0.92, 0.96, 1.0) * (softbox1 * 1.4 + softbox2 * 1.15);
        env += vec3(0.60, 0.80, 1.0) * rimStrip * 0.58;
        env += vec3(0.76, 0.85, 1.0) * lightning * (0.45 + y * 0.65);
        return env;
      }

      void main() {
        vec3 V = normalize(cameraPosition - vWorldPos);

        // Screen-space flat facet normal guarded against degenerate slivers
        vec3 geoCross = cross(dFdx(vWorldPos), dFdy(vWorldPos));
        vec3 geoFlatN = length(geoCross) > 1e-6 ? normalize(geoCross) : vFacetNormal;

        float facetBlend = smoothstep(0.16, 0.88, vLocalMorph);
        vec3 crystalN = normalize(mix(vFacetNormal, geoFlatN, 0.58));
        vec3 N = normalize(mix(vSmoothNormal, crystalN, facetBlend));

        // Flip normal cleanly when viewing inner walls from inside the droplet!
        bool isInsideWall = !gl_FrontFacing;
        if (dot(N, V) < 0.0) N = -N;

        float NdotV = clamp(dot(N, V), 0.0, 1.0);
        float F0 = mix(0.045, 0.16, vLocalMorph);
        float fresnel = F0 + (1.0 - F0) * pow(1.0 - NdotV, mix(3.2, 2.3, vLocalMorph));

        vec3 R = reflect(-V, N);
        vec3 envRefl = sampleStormEnv(R, uLightning);

        // Cauchy chromatic RGB dispersion
        float etaBase = mix(1.0 / 1.333, 1.0 / 1.64, vLocalMorph);
        float dispSpread = mix(0.012, 0.062 + uDispersion * 0.052, vLocalMorph);
        vec3 refrR = refract(-V, N, etaBase - dispSpread);
        vec3 refrG = refract(-V, N, etaBase);
        vec3 refrB = refract(-V, N, etaBase + dispSpread);

        vec3 envRefr = vec3(
          sampleStormEnv(refrR, uLightning).r,
          sampleStormEnv(refrG, uLightning).g,
          sampleStormEnv(refrB, uLightning).b
        );

        // Liquid internal texture: undulating macro caustics on curved water surface
        float liquidWave = sin(vLocalPos.x * 11.0 + uTime * 2.4) * cos(vLocalPos.y * 10.0 - uTime * 2.0) * 0.5 + 0.5;
        float liquidCaustic = pow(liquidWave, 3.2) * (1.0 - vLocalMorph);

        vec3 waterInterior = mix(vec3(0.025, 0.085, 0.21), envRefr * 0.88, 0.58);
        waterInterior += vec3(0.45, 0.80, 1.0) * liquidCaustic * (0.28 + uInsideFactor * 0.55);

        // Subtle curved lower water caustic highlight when viewed from outside
        float outerCaustic = pow(max(0.0, 1.0 - abs(NdotV - 0.52) * 3.5), 3.0)
                           * smoothstep(0.25, -0.55, vLocalPos.y)
                           * (1.0 - vLocalMorph);
        waterInterior += vec3(0.58, 0.84, 1.0) * outerCaustic * 0.62;

        vec3 crystalInterior = mix(vec3(0.022, 0.042, 0.105), envRefr * 0.94, 0.66);
        vec3 bodyColor = mix(waterInterior, crystalInterior, vLocalMorph);

        // Crisp multi-light specular highlights
        vec3 L1 = normalize(vec3(-0.55, 0.78, 0.72));
        vec3 L2 = normalize(vec3(0.75, 0.35, 0.65));
        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        float specPow = mix(96.0, 190.0, vLocalMorph);
        float spec1 = pow(max(dot(N, H1), 0.0), specPow);
        float spec2 = pow(max(dot(N, H2), 0.0), specPow * 0.8);

        // Subtle crisp white glint in Scene 1 establishing shot so the hero raindrop stands out
        float glintSpec = pow(max(dot(N, H1), 0.0), 16.0) * uWhiteGlint;

        // 1. Glowing white-blue interior crystallization energy (Scene 4)
        float coreGlow = pow(isInsideWall ? (1.0 - NdotV * 0.6) : NdotV, 1.65) * uCrystalEnergy;
        vec3 energyColor = mix(vec3(0.38, 0.78, 1.0), vec3(0.94, 0.98, 1.0), clamp(coreGlow, 0.0, 1.0));

        // 2. Geometric lattice lines forming across the water surface -> crisp optical crystal ridges
        float edgeThin = 1.0 - smoothstep(0.0, 0.25, vEdgeDist);
        float edgeSharp = 1.0 - smoothstep(0.0, 0.11, vEdgeDist);
        // Secondary triangular micro-facet web visible during transformation inside the droplet
        float triGrid = abs(sin(vLocalPos.x * 16.0 + vLocalPos.y * 9.2) * sin(vLocalPos.y * 15.0 - vLocalPos.z * 11.0));
        float microFacetLines = smoothstep(0.93, 0.995, 1.0 - triGrid) * uFacetLines * 0.65;

        float shimmerPulse = 0.68 + 0.32 * sin(uTime * 6.5 + vLocalPos.y * 7.0 + vLocalPos.x * 5.0);
        vec3 crystalLineCol = mix(vec3(0.48, 0.88, 1.0), vec3(1.0), edgeSharp)
                            * (edgeThin + microFacetLines) * uFacetLines * shimmerPulse * 1.48;

        float bevelGlint = vIsBevel * (0.38 + fresnel * 1.15) * vLocalMorph;
        vec3 glassEdgeCol = vec3(0.84, 0.94, 1.0) * (edgeSharp * 0.65 + bevelGlint * 0.58) * vLocalMorph;

        // 3. Increasingly colorful internal rainbow reflections on facets
        float spectrumCoord = fract(
          0.5 - vLocalPos.y * 0.42 + vLocalPos.x * 0.26 + dot(R, vec3(0.4, 0.6, 0.3)) * 0.35 + (1.0 - NdotV) * 0.25
        );
        vec3 rainbowTint = spectralColor(spectrumCoord);
        float rightFaceMask = smoothstep(-0.15, 0.72, vLocalPos.x);
        float internalRainbow = (edgeThin * 0.65 + fresnel * 0.78 + rightFaceMask * 0.75 + (isInsideWall ? 0.45 : 0.0)) * uDispersion;

        // 4. Internal refracted white-to-spectral light shaft inside the crystal when beam hits (Scene 5)
        float beamPathY = vLocalPos.y - (vLocalPos.x * 0.06 - 0.04);
        float internalRay = exp(-beamPathY * beamPathY * 18.0) * uBeamCharge;
        vec3 internalRayCol = mix(vec3(1.0), rainbowTint, smoothstep(-0.35, 0.55, vLocalPos.x));

        vec3 finalCol = mix(bodyColor, envRefl, clamp(fresnel * 0.92, 0.0, 0.96));
        finalCol += vec3(0.96, 0.98, 1.0) * (spec1 * 1.4 + spec2 * 0.95 + glintSpec * 1.5);
        finalCol += energyColor * coreGlow * 0.85;
        finalCol += crystalLineCol;
        finalCol += glassEdgeCol;
        finalCol += rainbowTint * internalRainbow * 0.58;
        finalCol += internalRayCol * internalRay * 0.75;
        finalCol += vec3(0.95, 0.98, 1.0) * uImpactFlash * (0.45 + fresnel * 0.95);

        // Calibrated glass/water opacity — lighter when viewing through from inside so particles & facets shine crisply
        float baseAlpha = isInsideWall
          ? mix(0.28, 0.24, vLocalMorph)
          : mix(0.42, 0.34, vLocalMorph);
        float opticalAlpha = clamp(
          baseAlpha + fresnel * 0.66 + edgeSharp * 0.44 * vLocalMorph + edgeThin * uFacetLines * 0.45 + coreGlow * 0.32 + internalRay * 0.34 + uImpactFlash * 0.35,
          0.0,
          0.98
        ) * uAlpha;

        gl_FragColor = vec4(finalCol, opticalAlpha);
      }
    `,
  });
}

/**
 * 4. Optical Surface-Tension Entry Portal Shader
 * Mounted just in front of the camera so that as the camera travels THROUGH the curved
 * water droplet surface (Scene 3), the viewer experiences an unmistakable, physical
 * macro water-wall penetration with optical magnification rings, chromatic refraction
 * edge bending, and curved liquid specular reflections — zero cut!
 */
export function createMeniscusPortalMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      /** 0..1 penetration wave progress as camera pierces the liquid meniscus */
      uWaveProgress: { value: 0 },
      /** 0..1 overall intensity of optical surface-tension distortion */
      uIntensity: { value: 0 },
      /** 0..1 subtle ambient liquid peripheral lens refraction while inside the droplet */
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

        // Expanding optical surface-tension meniscus ring sweeping past the camera lens
        float ringRadius = mix(0.05, 1.48, uWaveProgress);
        float waveRipple = sin(angle * 7.0 + uTime * 5.0) * 0.025 + cos(angle * 11.0 - uTime * 4.0) * 0.015;
        float distFromRing = abs((r + waveRipple) - ringRadius);

        // Chromatic RGB dispersion split across the water entry boundary
        float ringR = exp(-pow((distFromRing - 0.032) * 14.0, 2.0));
        float ringG = exp(-pow(distFromRing * 15.0, 2.0));
        float ringB = exp(-pow((distFromRing + 0.032) * 14.0, 2.0));

        vec3 ringCol = vec3(ringR * 0.72, ringG * 0.92, ringB * 1.15);

        // Broad curved magnification specular sheen flashing softly across the lens during entry
        float lensFlash = exp(-r * r * 2.2) * sin(uWaveProgress * 3.14159265) * 0.42;
        vec3 flashCol = vec3(0.68, 0.88, 1.0) * lensFlash;

        // Subtle curved liquid peripheral refraction rim while suspended inside the droplet
        float edgeMask = smoothstep(0.58, 1.32, r);
        float causticStreak = (sin(angle * 8.0 + uTime * 1.8) * 0.5 + 0.5) * 0.55 + 0.45;
        vec3 submergedCol = mix(vec3(0.18, 0.52, 0.96), vec3(0.58, 0.36, 0.96), sin(angle + uTime * 0.6) * 0.5 + 0.5)
                          * edgeMask * causticStreak * uSubmergedRim * 0.42;

        vec3 col = (ringCol * 0.85 + flashCol) * uIntensity + submergedCol;
        float alpha = clamp((ringG * 0.75 + lensFlash) * uIntensity + edgeMask * uSubmergedRim * 0.38, 0.0, 0.92);

        if (alpha < 0.003) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * 5. Volumetric Optical Light Beam Shader (White Beam + 7 Spectral Rainbow Beams)
 */
export function createLightBeamMaterial(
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
      uTime: { value: 0 },
      uProgress: { value: 0 },
      uIntensity: { value: 1.0 },
      uIsWhite: { value: isWhiteBeam ? 1.0 : 0.0 },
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
      uniform float uTime;
      uniform float uProgress;
      uniform float uIntensity;
      uniform float uIsWhite;

      void main() {
        if (uProgress <= 0.001 || uIntensity <= 0.001) discard;

        float headEdge = 1.0 - smoothstep(max(0.0, uProgress - 0.08), uProgress + 0.015, vUv.x);
        if (headEdge <= 0.001) discard;

        float spread = mix(0.62, 1.15, vUv.x);
        float d = abs(vUv.y - 0.5) * 2.0 / spread;

        float core = exp(-d * d * mix(16.0, 26.0, uIsWhite));
        float halo = exp(-d * d * mix(3.4, 5.2, uIsWhite));

        float startFade = smoothstep(0.0, 0.035, vUv.x);
        float farFade = mix(1.0 - smoothstep(0.74, 1.0, vUv.x), 1.0, uIsWhite * 0.65);

        float shimmer = 0.92 + 0.08 * sin(vUv.x * 16.0 - uTime * 3.8);

        vec3 coreColor = mix(uColor, vec3(1.0), mix(0.52, 0.95, uIsWhite));
        vec3 col = coreColor * core * 1.18 + uColor * halo * 0.68;

        float tipPulse = exp(-pow((vUv.x - uProgress) * 18.0, 2.0)) * (1.0 - smoothstep(0.92, 1.0, uProgress));
        col += vec3(1.0) * tipPulse * core * 0.75;

        float alpha = (core * 0.95 + halo * 0.52) * headEdge * startFade * farFade * shimmer * uIntensity;
        if (alpha < 0.002) discard;

        gl_FragColor = vec4(col * alpha, alpha);
      }
    `,
  });
}

/**
 * 6. Optical Impact Flash & White Glint Flare Shader
 */
export function createOpticalFlareMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uIntensity: { value: 0 },
      uColor: { value: new THREE.Color(0xffffff) },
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
      uniform float uIntensity;
      uniform vec3 uColor;

      void main() {
        if (uIntensity <= 0.002) discard;
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);

        float glow = exp(-r * r * 6.5);
        float halo = exp(-r * r * 1.8) * 0.42;
        float streak = exp(-abs(p.y) * 14.0) * exp(-abs(p.x) * 1.9) * 0.55;
        float star = exp(-abs(p.x) * 18.0) * exp(-abs(p.y) * 3.5) * 0.35;

        float total = (glow + halo + streak + star) * uIntensity;
        vec3 col = mix(vec3(0.75, 0.88, 1.0), uColor, clamp(glow + 0.35, 0.0, 1.0));
        gl_FragColor = vec4(col * total, total);
      }
    `,
  });
}
