import * as THREE from 'three';

interface HalfSpacePlane {
  nx: number;
  ny: number;
  nz: number;
  dist: number;
  isBevel: boolean;
}

function normalizePlane(
  x: number,
  y: number,
  z: number,
  dist: number,
  isBevel = false,
): HalfSpacePlane {
  const len = Math.hypot(x, y, z);
  return {
    nx: x / len,
    ny: y / len,
    nz: z / len,
    dist,
    isBevel,
  };
}

/**
 * Precision scientific BK7 equilateral triangular optical glass prism
 * with crisp, realistic chamfered glass edges (matches real physics prism proportions).
 */
const PRISM_PLANES: HalfSpacePlane[] = [
  // Primary 5 optical glass faces
  normalizePlane(0, -1, 0, 0.56, false), // Bottom base
  normalizePlane(-Math.sqrt(3) / 2, 0.5, 0, 0.56, false), // Left incident face
  normalizePlane(Math.sqrt(3) / 2, 0.5, 0, 0.56, false), // Right dispersive exit face
  normalizePlane(0, 0, 1, 0.46, false), // Front triangular face
  normalizePlane(0, 0, -1, 0.46, false), // Back triangular face

  // Fine precision optical glass edge chamfers (sharp, clean real glass ridges)
  normalizePlane(0, 1, 0, 1.075, true), // Top apex chamfer
  normalizePlane(-Math.sqrt(3) / 2, -0.5, 0, 1.075, true), // Bottom-left chamfer
  normalizePlane(Math.sqrt(3) / 2, -0.5, 0, 1.075, true), // Bottom-right chamfer

  // Front & back subtle optical perimeter chamfers (catch realistic crisp white reflections)
  normalizePlane(0, -1, 1.25, 0.695, true),
  normalizePlane(-Math.sqrt(3) / 2, 0.5, 1.25, 0.695, true),
  normalizePlane(Math.sqrt(3) / 2, 0.5, 1.25, 0.695, true),
  normalizePlane(0, -1, -1.25, 0.695, true),
  normalizePlane(-Math.sqrt(3) / 2, 0.5, -1.25, 0.695, true),
  normalizePlane(Math.sqrt(3) / 2, 0.5, -1.25, 0.695, true),
];

function projectRayToPrism(dx: number, dy: number, dz: number): {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  edgeProximity: number;
  isBevel: number;
} {
  let minT = Infinity;
  let secondT = Infinity;
  let winPlane = PRISM_PLANES[0];

  for (let i = 0; i < PRISM_PLANES.length; i++) {
    const p = PRISM_PLANES[i];
    const denom = p.nx * dx + p.ny * dy + p.nz * dz;
    if (denom > 1e-5) {
      const t = p.dist / denom;
      if (t < minT) {
        secondT = minT;
        minT = t;
        winPlane = p;
      } else if (t < secondT) {
        secondT = t;
      }
    }
  }

  const gap = Math.max(0, secondT - minT);
  const edgeProximity = Math.min(1, gap / 0.11);

  return {
    x: dx * minT,
    y: dy * minT,
    z: dz * minT,
    nx: winPlane.nx,
    ny: winPlane.ny,
    nz: winPlane.nz,
    edgeProximity,
    isBevel: winPlane.isBevel ? 1.0 : 0.0,
  };
}

/**
 * Generates a single unified BufferGeometry for the hero raindrop that
 * continuously transforms from spherical/teardrop water -> angular planes ->
 * sharp triangular optical glass prism without ever swapping meshes.
 */
export function createWaterToPrismGeometry(detail = 22): THREE.BufferGeometry {
  const base = new THREE.IcosahedronGeometry(1.0, detail);
  const nonIndexed = base.index ? base.toNonIndexed() : base;
  base.dispose();

  const posAttr = nonIndexed.attributes.position as THREE.BufferAttribute;
  const count = posAttr.count;

  const spherePositions = new Float32Array(count * 3);
  const prismPositions = new Float32Array(count * 3);
  const smoothNormals = new Float32Array(count * 3);
  const facetNormals = new Float32Array(count * 3);
  const edgeDistances = new Float32Array(count);
  const crystalPhase = new Float32Array(count);
  const isBevelAttr = new Float32Array(count);

  const dropletRadius = 0.68;

  for (let i = 0; i < count; i++) {
    const vx = posAttr.getX(i);
    const vy = posAttr.getY(i);
    const vz = posAttr.getZ(i);
    const len = Math.hypot(vx, vy, vz) || 1;
    const dx = vx / len;
    const dy = vy / len;
    const dz = vz / len;

    spherePositions[i * 3] = dx * dropletRadius;
    spherePositions[i * 3 + 1] = dy * dropletRadius;
    spherePositions[i * 3 + 2] = dz * dropletRadius;

    smoothNormals[i * 3] = dx;
    smoothNormals[i * 3 + 1] = dy;
    smoothNormals[i * 3 + 2] = dz;

    const hit = projectRayToPrism(dx, dy, dz);
    prismPositions[i * 3] = hit.x;
    prismPositions[i * 3 + 1] = hit.y;
    prismPositions[i * 3 + 2] = hit.z;

    facetNormals[i * 3] = hit.nx;
    facetNormals[i * 3 + 1] = hit.ny;
    facetNormals[i * 3 + 2] = hit.nz;

    edgeDistances[i] = hit.edgeProximity;
    isBevelAttr[i] = hit.isBevel;

    // Smooth wave propagation from edges inward so geometric lines and flat faces visibly crystallize
    const verticalSweep = (1.0 - hit.edgeProximity) * 0.45 + (dy * 0.5 + 0.5) * 0.35 + (dx * 0.5 + 0.5) * 0.2;
    crystalPhase[i] = Math.max(0, Math.min(1, verticalSweep));
  }

  // Refine per-triangle flat normal for optical plane precision
  const pA = new THREE.Vector3();
  const pB = new THREE.Vector3();
  const pC = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const triN = new THREE.Vector3();

  for (let i = 0; i < count; i += 3) {
    pA.set(prismPositions[i * 3], prismPositions[i * 3 + 1], prismPositions[i * 3 + 2]);
    pB.set(prismPositions[(i + 1) * 3], prismPositions[(i + 1) * 3 + 1], prismPositions[(i + 1) * 3 + 2]);
    pC.set(prismPositions[(i + 2) * 3], prismPositions[(i + 2) * 3 + 1], prismPositions[(i + 2) * 3 + 2]);
    e1.subVectors(pB, pA);
    e2.subVectors(pC, pA);
    triN.crossVectors(e1, e2);
    if (triN.lengthSq() > 1e-10) {
      triN.normalize();
      for (let k = 0; k < 3; k++) {
        const idx = (i + k) * 3;
        const ax = facetNormals[idx] * 0.68 + triN.x * 0.32;
        const ay = facetNormals[idx + 1] * 0.68 + triN.y * 0.32;
        const az = facetNormals[idx + 2] * 0.68 + triN.z * 0.32;
        const nLen = Math.hypot(ax, ay, az) || 1;
        facetNormals[idx] = ax / nLen;
        facetNormals[idx + 1] = ay / nLen;
        facetNormals[idx + 2] = az / nLen;
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(spherePositions, 3));
  geometry.setAttribute('aPrismPosition', new THREE.BufferAttribute(prismPositions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(smoothNormals, 3));
  geometry.setAttribute('aFacetNormal', new THREE.BufferAttribute(facetNormals, 3));
  geometry.setAttribute('aEdgeDist', new THREE.BufferAttribute(edgeDistances, 1));
  geometry.setAttribute('aCrystalPhase', new THREE.BufferAttribute(crystalPhase, 1));
  geometry.setAttribute('aIsBevel', new THREE.BufferAttribute(isBevelAttr, 1));

  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 2.4);

  nonIndexed.dispose();
  return geometry;
}

/**
 * Generates an inner clear optical glass prism core that gives physical depth
 * and authentic double-wall internal reflection once the glass prism forms.
 */
export function createInnerGlassCoreGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  const r = 0.72;
  shape.moveTo(0, r * 1.02);
  shape.lineTo(-r * 0.88, -r * 0.52);
  shape.lineTo(r * 0.88, -r * 0.52);
  shape.closePath();

  const extrude = new THREE.ExtrudeGeometry(shape, {
    depth: 0.38,
    bevelEnabled: true,
    bevelThickness: 0.04,
    bevelSize: 0.03,
    bevelSegments: 2,
  });
  extrude.center();
  return extrude;
}

/**
 * Generates the exact teardrop silhouette shared identically by all falling
 * raindrops at the start of the sequence so every drop matches the hero drop.
 */
export function createIdenticalRaindropGeometry(radius = 0.088): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(radius, 18, 18);
  const pos = geo.attributes.position as THREE.BufferAttribute;

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ny = y / radius; // -1..1

    // Smooth natural falling teardrop profile matching the hero droplet vertex shader
    const upperFactor = Math.max(0, ny);
    const taper = 1.0 - upperFactor * upperFactor * 0.64;
    const stretchY = ny > 0 ? y * (1.0 + upperFactor * 0.58) : y * 0.94;

    pos.setXYZ(i, x * taper * 0.84, stretchY, z * taper * 0.84);
  }

  geo.computeVertexNormals();
  return geo;
}

