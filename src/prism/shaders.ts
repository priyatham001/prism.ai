import * as THREE from 'three';

/**
 * 1. Volumetric Storm Cloud & Lightning Backdrop Shader
 * Deep dark navy-blue atmosphere with drifting purple, royal blue, and subtle pink
 * volumetric clouds illuminated dynamically from within by subtle lightning flashes.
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

        // Deep cinematic dark navy sky gradient
        vec3 deepNavy = vec3(0.014, 0.022, 0.062);
        vec3 midIndigo = vec3(0.036, 0.052, 0.145);
        vec3 upperViolet = vec3(0.082, 0.044, 0.185);
        vec3 col = mix(deepNavy, midIndigo, smoothstep(0.0, 0.72, uv.y));
        col = mix(col, upperViolet, smoothstep(0.45, 1.0, uv.y) * 0.65);

        // Subtle star-mist micro sparkles in upper open patches
        float skyDust = pow(hash(floor(uv * vec2(260.0, 160.0))), 24.0) * smoothstep(0.55, 0.98, uv.y);
        col += vec3(0.55, 0.72, 1.0) * skyDust * 0.35;

        // Multi-layer drifting volumetric storm clouds
        float drift = uTime * 0.042;
        vec2 q = vec2(fbm(p * 1.45 + vec2(drift, 0.12)), fbm(p * 1.45 + vec2(-drift * 0.6, 2.4)));
        float cloudMain = fbm(p * 2.1 + 1.35 * q + vec2(drift * 0.7, -drift * 0.2));
        float cloudDetail = fbm(p * 4.2 - q * 0.9 + vec2(drift * 1.15, 0.5));

        // Frame upper storm canopy and soft atmospheric lower cloud banks
        float upperCanopy = smoothstep(0.32, 0.94, uv.y);
        float sideBanks = smoothstep(0.18, 0.92, abs(uv.x - 0.5) * 1.55);
        float cloudMask = clamp(upperCanopy * 0.92 + sideBanks * 0.32 + (1.0 - smoothstep(0.0, 0.35, uv.y)) * 0.25, 0.0, 1.0);

        float density = smoothstep(0.34, 0.78, cloudMain * 0.75 + cloudDetail * 0.32) * cloudMask;

        // Volumetric cloud shading: dark storm belly + glowing purple/blue/pink rims
        float ridge = smoothstep(0.42, 0.82, cloudDetail) * density;
        vec3 cloudShadow = vec3(0.028, 0.034, 0.095);
        vec3 royalBlue = vec3(0.12, 0.36, 0.82);
        vec3 mysticPurple = vec3(0.44, 0.18, 0.78);
        vec3 subtlePink = vec3(0.76, 0.22, 0.58);

        // Left-cool blue, right-mystic purple & pink (inspired by storm reference)
        float lrMix = smoothstep(0.15, 0.85, uv.x + (q.x - 0.5) * 0.28);
        vec3 rimTint = mix(royalBlue, mysticPurple, lrMix);
        rimTint = mix(rimTint, subtlePink, smoothstep(0.55, 0.95, uv.x) * smoothstep(0.45, 0.95, uv.y) * 0.65);

        vec3 cloudColor = mix(cloudShadow, rimTint * 0.55, ridge * 0.88);
        cloudColor += rimTint * pow(ridge, 2.2) * 0.42;

        // Lightning internal cloud illumination
        float distL = length((uv - uLightningPos) * vec2(aspect, 1.0));
        float lightningFalloff = exp(-distL * 2.55) * uLightning;
        vec3 lightningTint = mix(vec3(0.68, 0.82, 1.0), vec3(0.88, 0.62, 1.0), 0.38);
        cloudColor += lightningTint * lightningFalloff * (0.45 + density * 1.45);
        col += lightningTint * exp(-distL * 4.2) * uLightning * 0.28;

        // Composite volumetric clouds over night sky
        col = mix(col, cloudColor, clamp(density * 0.94, 0.0, 0.95));

        // Subtle atmospheric volumetric aura around the crystal prism when active
        float distP = length((uv - uPrismUv) * vec2(aspect, 1.0));
        vec3 prismAura = mix(vec3(0.18, 0.42, 0.95), vec3(0.62, 0.32, 0.95), uv.x);
        col += prismAura * exp(-distP * 3.1) * uPrismGlow * 0.24;

        // Soft cinematic vignette
        float vig = smoothstep(1.38, 0.32, length((uv - 0.5) * vec2(1.18, 1.05)));
        col *= mix(0.55, 1.0, vig);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/**
 * 2. 3D Volumetric Cloud Puff Layer Material
 * Soft layered cloud banks floating in 3D depth space for parallax camera drift
 * and realistic lightning backlighting behind the gathering droplet.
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
        // Volumetric silver-violet lightning scatter through cloud ridges
        col += vec3(0.75, 0.84, 1.0) * uLightning * (0.25 + edgeGlow * 0.95);

        float alpha = shape * uOpacity;
        if (alpha < 0.005) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * 3. Hero Water-Droplet-to-Crystal-Prism Optical Morph Shader
 * Smoothly transforms the liquid droplet (with realistic surface tension wobble,
 * teardrop meniscus taper, water Fresnel reflections) into a precision-faceted
 * diamond-like triangular optical prism (with crisp flat faces, glowing geometric
 * crystallization lines during morph, internal chromatic dispersion, and
 * internal refracted light glow when the white beam strikes).
 */
export function createDropletPrismMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: true,
    side: THREE.FrontSide,
    uniforms: {
      uTime: { value: 0 },
      /** 0.0 = liquid water droplet, 1.0 = faceted triangular crystal prism */
      uMorph: { value: 0 },
      /** 0.0 = spherical, 1.0 = elongated falling/gathering teardrop shape */
      uTeardrop: { value: 1.0 },
      /** Hydrodynamic liquid oscillation strength (fades to 0 as water freezes into crystal) */
      uWobble: { value: 0.4 },
      /** 0..1 internal white-blue crystallization energy during 5s–8s */
      uCrystalEnergy: { value: 0 },
      /** 0..1 glowing geometric facet lattice visibility during 5.2s–7.8s */
      uFacetLines: { value: 0 },
      /** 0..1 internal rainbow dispersion glow inside the crystal (6.5s–15s) */
      uDispersion: { value: 0 },
      /** 0..1 optical flash & internal light shaft when white beam strikes (8.8s–15s) */
      uBeamCharge: { value: 0 },
      /** 0..1 momentary impact flash peak right at 8.9s */
      uImpactFlash: { value: 0 },
      /** Lightning reflection boost */
      uLightning: { value: 0 },
      /** Overall opacity (for gathering from cloud in Scene 1) */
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
        // Organic staggered crystallization wave so facets propagate visibly across the droplet
        float localM = clamp((uMorph * 1.32) - (aCrystalPhase * 0.32), 0.0, 1.0);
        localM = localM * localM * (3.0 - 2.0 * localM);
        vLocalMorph = localM;

        // 1. Liquid water droplet with natural surface-tension teardrop taper
        vec3 dropPos = position;
        float yNorm = clamp((dropPos.y / 0.72) * 0.5 + 0.5, 0.0, 1.0);

        // Teardrop upper elongation + bottom plumpness
        float upperTaper = pow(yNorm, 2.35) * uTeardrop;
        dropPos.x *= 1.0 - upperTaper * 0.64 + (1.0 - yNorm) * 0.08 * uTeardrop;
        dropPos.z *= 1.0 - upperTaper * 0.64 + (1.0 - yNorm) * 0.08 * uTeardrop;
        dropPos.y += upperTaper * 0.52;

        // Subtle hydrodynamic surface-tension wobble (only while liquid)
        float liquidMask = (1.0 - localM) * uWobble;
        float ripple = sin(uTime * 5.2 + dropPos.y * 4.5) * 0.032
                     + cos(uTime * 3.8 + dropPos.x * 5.0) * 0.018;
        dropPos += normalize(position) * ripple * liquidMask;

        // Subtle crystallization shimmer tremor right at the morph transition frontier
        float frontier = sin(localM * 3.14159265) * uCrystalEnergy;
        dropPos += aFacetNormal * sin(uTime * 18.0 + aCrystalPhase * 22.0) * 0.008 * frontier;

        // 2. Continuous vertex morph from water droplet -> crystal prism
        vec3 morphedPos = mix(dropPos, aPrismPosition, localM);

        // Compute world position and normals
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

      // Spectral palette lookup (Red -> Orange -> Yellow -> Green -> Blue -> Indigo -> Violet)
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

      // Procedural studio + storm cloud environment reflection
      vec3 sampleStormEnv(vec3 dir, float lightning) {
        float y = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
        float x = clamp(dir.x * 0.5 + 0.5, 0.0, 1.0);

        vec3 bottomCol = vec3(0.02, 0.04, 0.11);
        vec3 midCol = mix(vec3(0.11, 0.30, 0.72), vec3(0.45, 0.18, 0.78), x);
        vec3 topCol = mix(vec3(0.24, 0.52, 0.96), vec3(0.76, 0.28, 0.68), smoothstep(0.35, 0.9, x));

        vec3 env = mix(bottomCol, midCol, smoothstep(0.12, 0.55, y));
        env = mix(env, topCol, smoothstep(0.55, 0.95, y));

        // Crisp overhead studio softbox highlights for glass realism
        float softbox1 = pow(max(0.0, dot(dir, normalize(vec3(-0.55, 0.72, 0.42)))), 28.0);
        float softbox2 = pow(max(0.0, dot(dir, normalize(vec3(0.68, 0.45, 0.58)))), 42.0);
        float rimStrip = pow(max(0.0, dot(dir, normalize(vec3(-0.85, -0.15, 0.50)))), 18.0);

        env += vec3(0.92, 0.96, 1.0) * (softbox1 * 1.35 + softbox2 * 1.15);
        env += vec3(0.60, 0.78, 1.0) * rimStrip * 0.55;
        env += vec3(0.76, 0.85, 1.0) * lightning * (0.45 + y * 0.65);

        return env;
      }

      void main() {
        vec3 V = normalize(cameraPosition - vWorldPos);

        // True geometric screen-space flat normal of the morphed mesh (guarded against degenerate edges)
        vec3 geoCross = cross(dFdx(vWorldPos), dFdy(vWorldPos));
        vec3 geoFlatN = length(geoCross) > 1e-6 ? normalize(geoCross) : vFacetNormal;
        // Blend between smooth spherical liquid normal and sharp flat crystal normal
        float facetBlend = smoothstep(0.18, 0.88, vLocalMorph);
        vec3 crystalN = normalize(mix(vFacetNormal, geoFlatN, 0.55));
        vec3 N = normalize(mix(vSmoothNormal, crystalN, facetBlend));

        // Ensure normal faces camera
        if (dot(N, V) < 0.0) N = -N;

        float NdotV = clamp(dot(N, V), 0.0, 1.0);
        // Water IOR (~1.33 -> F0 0.02) transitions to Diamond/Optical Flint Glass IOR (~2.1 -> F0 0.13)
        float F0 = mix(0.04, 0.15, vLocalMorph);
        float fresnel = F0 + (1.0 - F0) * pow(1.0 - NdotV, mix(3.4, 2.5, vLocalMorph));

        // Reflected storm & studio environment
        vec3 R = reflect(-V, N);
        vec3 envRefl = sampleStormEnv(R, uLightning);

        // Physically-inspired chromatic refraction (Cauchy RGB dispersion increases with crystal morph)
        float etaBase = mix(1.0 / 1.333, 1.0 / 1.62, vLocalMorph);
        float dispSpread = mix(0.008, 0.055 + uDispersion * 0.045, vLocalMorph);
        vec3 refrR = refract(-V, N, etaBase - dispSpread);
        vec3 refrG = refract(-V, N, etaBase);
        vec3 refrB = refract(-V, N, etaBase + dispSpread);

        vec3 envRefr = vec3(
          sampleStormEnv(refrR, uLightning).r,
          sampleStormEnv(refrG, uLightning).g,
          sampleStormEnv(refrB, uLightning).b
        );

        // Deep clear optical interior (water has soft cool silver-blue caustic; crystal has crisp clear depth)
        vec3 waterInterior = mix(vec3(0.03, 0.08, 0.18), envRefr * 0.85, 0.58);
        // Subtle water internal caustic ring at lower belly (like macro droplet reference)
        float waterCaustic = pow(max(0.0, 1.0 - abs(NdotV - 0.52) * 3.6), 3.0)
                           * smoothstep(0.25, -0.55, vLocalPos.y)
                           * (1.0 - vLocalMorph);
        waterInterior += vec3(0.55, 0.82, 1.0) * waterCaustic * 0.65;

        vec3 crystalInterior = mix(vec3(0.025, 0.04, 0.095), envRefr * 0.92, 0.62);
        vec3 bodyColor = mix(waterInterior, crystalInterior, vLocalMorph);

        // Sharp multi-light specular highlights
        vec3 L1 = normalize(vec3(-0.6, 0.8, 0.7));
        vec3 L2 = normalize(vec3(0.75, 0.35, 0.65));
        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        float specPow = mix(96.0, 180.0, vLocalMorph);
        float spec1 = pow(max(dot(N, H1), 0.0), specPow);
        float spec2 = pow(max(dot(N, H2), 0.0), specPow * 0.8);

        // 1. Magical white-blue inner energy glow during Water -> Crystal transformation (5-8s)
        float coreGlow = pow(NdotV, 1.8) * uCrystalEnergy;
        vec3 energyColor = mix(vec3(0.45, 0.78, 1.0), vec3(0.92, 0.97, 1.0), coreGlow);

        // 2. Geometric crystallization lines tracing along emerging crystal edges (5.2-7.8s)
        // Plus crisp permanent optical glass edge glints (8-15s)
        float edgeThin = 1.0 - smoothstep(0.0, 0.24, vEdgeDist);
        float edgeSharp = 1.0 - smoothstep(0.0, 0.11, vEdgeDist);
        float bevelGlint = vIsBevel * (0.35 + fresnel * 1.1) * vLocalMorph;

        float shimmerPulse = 0.65 + 0.35 * sin(uTime * 7.0 + vLocalPos.y * 8.0 + vLocalPos.x * 6.0);
        vec3 crystalLineCol = mix(vec3(0.55, 0.88, 1.0), vec3(1.0), edgeSharp)
                            * edgeThin * uFacetLines * shimmerPulse * 1.35;

        // Crisp optical glass prism edge rim highlight (always visible on crystal)
        vec3 glassEdgeCol = vec3(0.82, 0.92, 1.0) * (edgeSharp * 0.62 + bevelGlint * 0.55) * vLocalMorph;

        // 3. Internal spectral rainbow reflections along facets & right dispersive face
        float spectrumCoord = clamp(0.5 - vLocalPos.y * 0.45 + vLocalPos.x * 0.18 + (1.0 - NdotV) * 0.22, 0.0, 1.0);
        vec3 rainbowTint = spectralColor(spectrumCoord);
        float rightFaceMask = smoothstep(-0.15, 0.72, vLocalPos.x);
        float internalRainbow = (edgeThin * 0.55 + fresnel * 0.65 + rightFaceMask * 0.75) * uDispersion;

        // 4. Internal refracted white-to-spectral light shaft inside the crystal when beam hits
        float beamPathY = vLocalPos.y - (vLocalPos.x * 0.06 - 0.04);
        float internalRay = exp(-beamPathY * beamPathY * 18.0) * uBeamCharge;
        vec3 internalRayCol = mix(vec3(1.0), rainbowTint, smoothstep(-0.35, 0.55, vLocalPos.x));

        // Combine all physical & optical layers
        vec3 finalCol = mix(bodyColor, envRefl, clamp(fresnel * 0.92, 0.0, 0.96));
        finalCol += vec3(0.95, 0.98, 1.0) * (spec1 * 1.35 + spec2 * 0.95);
        finalCol += energyColor * coreGlow * 0.85;
        finalCol += crystalLineCol;
        finalCol += glassEdgeCol;
        finalCol += rainbowTint * internalRainbow * 0.52;
        finalCol += internalRayCol * internalRay * 0.72;
        finalCol += vec3(0.95, 0.98, 1.0) * uImpactFlash * (0.45 + fresnel * 0.95);

        // Calibrated glass/water opacity: crisp transparent center, luminous reflective rim & edges
        float baseAlpha = mix(0.42, 0.34, vLocalMorph);
        float opticalAlpha = clamp(
          baseAlpha + fresnel * 0.68 + edgeSharp * 0.42 * vLocalMorph + coreGlow * 0.35 + internalRay * 0.35 + uImpactFlash * 0.35,
          0.0,
          0.98
        ) * uAlpha;

        gl_FragColor = vec4(finalCol, opticalAlpha);
      }
    `,
  });
}

/**
 * 4. Volumetric Optical Light Beam Shader (used for pure white beam + 7 spectral rainbow beams)
 * Renders an ultra-clean, physically-inspired volumetric light shaft with a bright
 * optical core, smooth Gaussian dispersion halo, animated tip propagation (uProgress),
 * and subtle luminous dust-mote shimmer.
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
      /** 0..1 beam travel propagation along its length (left -> right) */
      uProgress: { value: 0 },
      /** Master intensity multiplier */
      uIntensity: { value: 1.0 },
      /** 1.0 for pure white incoming beam, 0.0 for spectral rainbow beams */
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
        // vUv.x = 0 at beam origin, 1 at far end
        // vUv.y = 0..1 across beam thickness (0.5 is center axis)
        if (uProgress <= 0.001 || uIntensity <= 0.001) discard;

        // Smooth advancing light front
        float headEdge = 1.0 - smoothstep(max(0.0, uProgress - 0.08), uProgress + 0.015, vUv.x);
        if (headEdge <= 0.001) discard;

        // Slight natural beam widening as it travels outward (optical dispersion spread)
        float spread = mix(0.62, 1.15, vUv.x);
        float d = abs(vUv.y - 0.5) * 2.0 / spread;

        // Sharp luminous optical core + soft volumetric aura
        float core = exp(-d * d * mix(16.0, 26.0, uIsWhite));
        float halo = exp(-d * d * mix(3.4, 5.2, uIsWhite));

        // Gentle fade at origin & far edge so beam never has hard rectangular clip
        float startFade = smoothstep(0.0, 0.035, vUv.x);
        float farFade = mix(1.0 - smoothstep(0.74, 1.0, vUv.x), 1.0, uIsWhite * 0.65);

        // Subtle atmospheric light-shimmer along the beam
        float shimmer = 0.92 + 0.08 * sin(vUv.x * 16.0 - uTime * 3.8);

        // Hot white-tinted optical center + saturated spectral halo
        vec3 coreColor = mix(uColor, vec3(1.0), mix(0.52, 0.95, uIsWhite));
        vec3 col = coreColor * core * 1.18 + uColor * halo * 0.68;

        // Extra crisp leading-edge optical glint while beam is actively traveling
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
 * 5. Optical Impact Flash & Internal Crystal Refraction Glow Shader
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

        // Radial optical core
        float glow = exp(-r * r * 6.5);
        float halo = exp(-r * r * 1.8) * 0.42;

        // Subtle horizontal anamorphic lens streak (controlled, Apple-grade)
        float streak = exp(-abs(p.y) * 14.0) * exp(-abs(p.x) * 1.9) * 0.55;
        // Subtle 4-point star glint
        float star = exp(-abs(p.x) * 18.0) * exp(-abs(p.y) * 3.5) * 0.35;

        float total = (glow + halo + streak + star) * uIntensity;
        vec3 col = mix(vec3(0.75, 0.88, 1.0), uColor, clamp(glow + 0.35, 0.0, 1.0));
        gl_FragColor = vec4(col * total, total);
      }
    `,
  });
}
