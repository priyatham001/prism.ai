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
 * Defines a precision-cut symmetrical 3D equilateral triangular crystal prism
 * with subtle optical bevels along its ridges and perimeter edges.
 */
const PRISM_PLANES: HalfSpacePlane[] = [
  // Primary 5 optical faces
  normalizePlane(0, -1, 0, 0.62, false), // Bottom base
  normalizePlane(-Math.sqrt(3) / 2, 0.5, 0, 0.62, false), // Left refractive face
  normalizePlane(Math.sqrt(3) / 2, 0.5, 0, 0.62, false), // Right dispersive face
  normalizePlane(0, 0, 1, 0.52, false), // Front triangular face
  normalizePlane(0, 0, -1, 0.52, false), // Back triangular face

  // Corner optical crown bevels (3 vertical ridges)
  normalizePlane(0, 1, 0, 1.15, true), // Top apex bevel
  normalizePlane(-Math.sqrt(3) / 2, -0.5, 0, 1.15, true), // Bottom-left corner bevel
  normalizePlane(Math.sqrt(3) / 2, -0.5, 0, 1.15, true), // Bottom-right corner bevel

  // Front & back perimeter optical bevels (catch crisp specular edge light)
  normalizePlane(0, -1, 1.15, 0.745, true),
  normalizePlane(-Math.sqrt(3) / 2, 0.5, 1.15, 0.745, true),
  normalizePlane(Math.sqrt(3) / 2, 0.5, 1.15, 0.745, true),
  normalizePlane(0, -1, -1.15, 0.745, true),
  normalizePlane(-Math.sqrt(3) / 2, 0.5, -1.15, 0.745, true),
  normalizePlane(Math.sqrt(3) / 2, 0.5, -1.15, 0.745, true),
];

/**
 * Computes exact ray intersection from origin along unit direction (dx, dy, dz)
 * against the convex crystal prism polyhedron, plus exact edge proximity for
 * geometric crystallization lines.
 */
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

  // Normalized distance to nearest crystal ridge/dihedral intersection (0 at edge, 1 deep on face)
  const gap = Math.max(0, secondT - minT);
  const edgeProximity = Math.min(1, gap / 0.14);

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
 * Generates a single unified BufferGeometry for the hero water droplet that
 * continuously transforms into a diamond-faceted crystal prism without ever
 * swapping meshes or breaking topology.
 */
export function createWaterToPrismGeometry(detail = 20): THREE.BufferGeometry {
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

  const dropletRadius = 0.72;

  for (let i = 0; i < count; i++) {
    const vx = posAttr.getX(i);
    const vy = posAttr.getY(i);
    const vz = posAttr.getZ(i);
    const len = Math.hypot(vx, vy, vz) || 1;
    const dx = vx / len;
    const dy = vy / len;
    const dz = vz / len;

    // 1. Spherical water droplet coordinates (base form before teardrop neck modulation in shader)
    spherePositions[i * 3] = dx * dropletRadius;
    spherePositions[i * 3 + 1] = dy * dropletRadius;
    spherePositions[i * 3 + 2] = dz * dropletRadius;

    smoothNormals[i * 3] = dx;
    smoothNormals[i * 3 + 1] = dy;
    smoothNormals[i * 3 + 2] = dz;

    // 2. Exact radial projection onto the faceted crystal prism
    const hit = projectRayToPrism(dx, dy, dz);
    prismPositions[i * 3] = hit.x;
    prismPositions[i * 3 + 1] = hit.y;
    prismPositions[i * 3 + 2] = hit.z;

    facetNormals[i * 3] = hit.nx;
    facetNormals[i * 3 + 1] = hit.ny;
    facetNormals[i * 3 + 2] = hit.nz;

    edgeDistances[i] = hit.edgeProximity;
    isBevelAttr[i] = hit.isBevel;

    // Organic wave phase so facets crystallize continuously across the surface
    const angleHash = Math.sin(dx * 5.2 + dy * 3.7 + dz * 4.3) * 0.5 + 0.5;
    const verticalSweep = (dy * 0.5 + 0.5) * 0.55 + (1.0 - hit.edgeProximity) * 0.25 + angleHash * 0.2;
    crystalPhase[i] = Math.max(0, Math.min(1, verticalSweep));
  }

  // Refine per-triangle flat normal from actual prism vertex positions for razor-sharp facets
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
        // Blend analytical plane normal with exact mesh triangle normal for ultra-clean lighting
        const ax = facetNormals[idx] * 0.65 + triN.x * 0.35;
        const ay = facetNormals[idx + 1] * 0.65 + triN.y * 0.35;
        const az = facetNormals[idx + 2] * 0.65 + triN.z * 0.35;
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

  // Generous bounding sphere so frustum culling never clips during morph or teardrop stretch
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 2.2);

  nonIndexed.dispose();
  return geometry;
}

/**
 * Generates an inner crystalline refraction core that stays hidden inside the
 * water droplet and blooms with internal rainbow caustics and faceted light
 * during crystallization and beam dispersion.
 */
export function createInnerCrystalCoreGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  const r = 0.78;
  shape.moveTo(0, r * 1.02);
  shape.lineTo(-r * 0.88, -r * 0.52);
  shape.lineTo(r * 0.88, -r * 0.52);
  shape.closePath();

  const extrude = new THREE.ExtrudeGeometry(shape, {
    depth: 0.42,
    bevelEnabled: true,
    bevelThickness: 0.08,
    bevelSize: 0.06,
    bevelSegments: 2,
  });
  extrude.center();
  return extrude;
}
