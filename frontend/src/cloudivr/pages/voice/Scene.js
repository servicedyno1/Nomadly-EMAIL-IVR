import React, { useMemo, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { OrbitControls, Html, Stars, Line } from '@react-three/drei';
import * as THREE from 'three';
import { C } from './model';

// createElement for mapped scene nodes (the dev visual-edits plugin wraps mapped JSX in DOM <span>s, which break the 3D tree).
const h = React.createElement;

function Label({ text, sub, color }) {
  return (
    <Html center distanceFactor={14} position={[0, -1.05, 0]} style={{ pointerEvents: 'none' }}>
      <div style={{ textAlign: 'center', whiteSpace: 'nowrap', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: color || '#e4e4e7', letterSpacing: '.04em', textShadow: '0 0 8px rgba(0,0,0,.9)' }}>{text}</div>
        {sub ? <div style={{ fontSize: 11, color: '#a1a1aa', textShadow: '0 0 6px rgba(0,0,0,.9)' }}>{sub}</div> : null}
      </div>
    </Html>
  );
}

function Spin({ children, speed = 0.4, pulse = 0 }) {
  const r = useRef();
  useFrame((s, d) => {
    if (!r.current) return;
    r.current.rotation.y += d * speed; r.current.rotation.x += d * speed * 0.35;
    if (pulse) { const k = 1 + Math.sin(s.clock.elapsedTime * (2 + pulse * 6)) * 0.04 * (0.5 + pulse); r.current.scale.setScalar(k); }
  });
  return <group ref={r}>{children}</group>;
}

function Node({ n, onPick, picked }) {
  const col = n.color;
  const mat = h('meshStandardMaterial', { color: col, emissive: col, emissiveIntensity: picked ? 1.6 : 0.9, wireframe: n.wire, transparent: true, opacity: n.dim ? 0.35 : 0.95 });
  const geo = {
    core: h('icosahedronGeometry', { args: [0.95, 1] }),
    kam: h('torusGeometry', { args: [0.7, 0.2, 16, 48] }),
    media: h('cylinderGeometry', { args: [0.55, 0.55, 0.35, 32] }),
    bot: h('boxGeometry', { args: [0.9, 0.9, 0.9] }),
    trunk: h('sphereGeometry', { args: [0.45, 32, 32] }),
    phone: h('octahedronGeometry', { args: [0.26, 0] }),
  }[n.shape];
  return h('group', { position: n.pos },
    h(Spin, { speed: n.shape === 'phone' ? 1.2 : 0.35, pulse: n.pulse || 0 },
      h('mesh', { onClick: (e) => { e.stopPropagation(); onPick(n.id); }, onPointerOver: () => { document.body.style.cursor = 'pointer'; }, onPointerOut: () => { document.body.style.cursor = ''; } }, geo, mat),
      n.shape === 'core' ? h('mesh', null, h('icosahedronGeometry', { args: [0.6, 0] }), h('meshStandardMaterial', { color: col, emissive: col, emissiveIntensity: 2 })) : null),
    h('pointLight', { color: col, intensity: n.shape === 'phone' ? 0.4 : 1.6, distance: 4 }),
    n.label ? h(Label, { text: n.label, sub: n.sub, color: col }) : null);
}

// A glowing packet that runs along a call's path, looping; several per call for a "stream" look.
function Packet({ curve, color, speed, offset }) {
  const r = useRef();
  useFrame((s) => { if (r.current) r.current.position.copy(curve.getPointAt(((s.clock.elapsedTime * speed) + offset) % 1)); });
  return <mesh ref={r}><sphereGeometry args={[0.12, 12, 12]} /><meshBasicMaterial color={color} toneMapped={false} /></mesh>;
}

function CallFlow({ call, pos }) {
  const pts = call.path.map(id => pos[id]).filter(Boolean);
  const curve = useMemo(() => (pts.length > 1 ? new THREE.CatmullRomCurve3(pts.map(p => new THREE.Vector3(...p)), false, 'catmullrom', 0.3) : null), [pts.map(p => p.join(',')).join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!curve) return null;
  const color = call.up ? C.ok : C.warn;
  return h('group', null,
    h(Line, { points: curve.getPoints(60), color, lineWidth: 2.5, transparent: true, opacity: 0.55 }),
    ...[0, 0.33, 0.66].map(o => h(Packet, { key: o, curve, color, speed: call.up ? 0.22 : 0.4, offset: o })));
}

export default function Scene({ nodes, links, calls, onPick, picked }) {
  const pos = Object.fromEntries(nodes.map(n => [n.id, n.pos]));
  return (
    <Canvas camera={{ position: [0, 3.5, 17], fov: 50 }} dpr={[1, 2]} onPointerMissed={() => onPick(null)} data-testid="voice-canvas">
      <color attach="background" args={['#05060a']} />
      <fog attach="fog" args={['#05060a', 18, 40]} />
      <ambientLight intensity={0.25} />
      <Stars radius={60} depth={30} count={2500} factor={3} fade speed={0.6} />
      <gridHelper args={[40, 40, '#1e1b4b', '#111827']} position={[0, -5, 0]} />
      {links.map(([a, b, active]) => (pos[a] && pos[b] ? h(Line, { key: `${a}-${b}`, points: [pos[a], pos[b]], color: active ? '#818cf8' : '#3f3f60', lineWidth: active ? 2 : 1.2, dashed: !active, dashSize: 0.3, gapSize: 0.18, transparent: true, opacity: active ? 0.9 : 0.85 }) : null))}
      {nodes.map(n => h(Node, { key: n.id, n, onPick, picked: picked === n.id }))}
      {calls.map(c => h(CallFlow, { key: c.id, call: c, pos }))}
      <OrbitControls enablePan={false} minDistance={7} maxDistance={30} autoRotate autoRotateSpeed={0.35} maxPolarAngle={Math.PI * 0.62} />
    </Canvas>
  );
}
