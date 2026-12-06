# Generates public/vinyl.glb: a grooved vinyl record whose label material ("Label")
# gets the #1 song's artwork at runtime.  Run: npm run model
import bpy, math, os

bpy.ops.wm.read_factory_settings(use_empty=True)

SEG = 160
LABEL_R = 0.34
# radial profile (radius, height): flat label, then fine grooves out to the rim
profile = [(0.0, 0.012)]
profile += [(LABEL_R * i / 8, 0.012) for i in range(1, 9)]
profile += [(LABEL_R + 0.01, 0.006)]
n = 140
for i in range(n + 1):
    r = LABEL_R + 0.02 + (0.97 - LABEL_R - 0.02) * i / n
    profile.append((r, 0.008 + 0.0012 * (i % 2)))  # alternating ridge/groove
profile += [(1.0, 0.006), (1.0, -0.006)]

verts, faces, mats, uvs = [], [], [], []
for ang_i in range(SEG):
    a = 2 * math.pi * ang_i / SEG
    for r, z in profile:
        verts.append((r * math.cos(a), r * math.sin(a), z))
P = len(profile)
for s in range(SEG):
    s2 = (s + 1) % SEG
    for k in range(P - 1):
        f = (s * P + k, s * P + k + 1, s2 * P + k + 1, s2 * P + k)
        faces.append(f)
        mats.append(0 if profile[k + 1][0] <= LABEL_R + 1e-6 else 1)
# flat underside
bottom = len(verts)
verts.append((0, 0, -0.006))
for s in range(SEG):
    s2 = (s + 1) % SEG
    faces.append((bottom, s2 * P + P - 1, s * P + P - 1))
    mats.append(1)

me = bpy.data.meshes.new("Vinyl")
me.from_pydata(verts, [], faces)
uv = me.uv_layers.new(name="UVMap")
for poly in me.polygons:
    poly.material_index = mats[poly.index]
    poly.use_smooth = True
    for li in poly.loop_indices:
        x, y, _ = verts[me.loops[li].vertex_index]
        uv.data[li].uv = (x / LABEL_R * 0.5 + 0.5, y / LABEL_R * 0.5 + 0.5)

def mat(name, color, rough, metal=0.0):
    m = bpy.data.materials.new(name)
    bsdf = m.node_tree.nodes["Principled BSDF"] if m.node_tree else None
    if bsdf is None:
        m.use_nodes = True
        bsdf = m.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    return m

me.materials.append(mat("Label", (0.9, 0.9, 0.9), 0.5))
me.materials.append(mat("Vinyl", (0.01, 0.01, 0.012), 0.18, 0.3))
obj = bpy.data.objects.new("Vinyl", me)
bpy.context.scene.collection.objects.link(obj)

out = os.path.join(os.path.dirname(__file__), "..", "public", "vinyl.glb")
bpy.ops.export_scene.gltf(filepath=os.path.abspath(out), export_format="GLB")
print("wrote", os.path.abspath(out))
