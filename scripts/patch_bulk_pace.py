import sys, shutil, time
p = sys.argv[1]
s = open(p).read()
a = "  if (m.esimId) { const e = await C('bsEsims').findOne({ _id: m.esimId, msisdn: { $ne: null } }); return onOpen(e) ? e : null }"
b = "      if ((await state()).reasons?.length) break\n    }"
if 'lease renewed per text' in s: print('ALREADY', p); sys.exit(0)
if s.count(a) != 1 or s.count(b) != 1: print('NOMATCH', p, s.count(a), s.count(b)); sys.exit(2)
shutil.copy(p, p + '.bak.pace.' + str(int(time.time())))
s = s.replace(a, "  if (m.esimId) { const e = await C('bsEsims').findOne({ _id: m.esimId, msisdn: { $ne: null } }); return onOpen(e) && roomIn(win.esim[e._id] ||= [], c.esimPerMin) ? e : null } // pinned lines keep the per-line pace too")
s = s.replace(b, "      if ((await state()).reasons?.length) break\n      if (!(await leader())) break // lease renewed per text: a long run must not let a second worker (own rate window) start sending\n    }")
open(p, 'w').write(s); print('PATCHED', p)
