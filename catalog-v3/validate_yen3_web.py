#!/usr/bin/env python3
import json, sys
from pathlib import Path
root=Path(sys.argv[1])
branch=json.loads((root/'web/branch.json').read_text(encoding='utf-8'))
gen=json.loads((root/'web/generation.json').read_text(encoding='utf-8'))
root_doc=json.loads((root/'web/root.json').read_text(encoding='utf-8'))
assert branch['id']=='yen3' and branch['name']=='Sách Yến 3'
assert gen['record_count']==117395 and gen['folder_count']==19877 and gen['file_count']==97518
assert len(root_doc['directories'])==19877
pages=sorted((root/'web/search').glob('*.json'))
assert len(pages)==98
seen=0
for i,p in enumerate(pages,1):
    d=json.loads(p.read_text(encoding='utf-8'))
    assert d['branch_id']=='yen3' and d['page']==i
    seen += len(d['items'])
assert seen==97518, (seen,97518)
assert (root/'active-generation.json').is_file()
print('PASS: 117395 records; 19877 folders; 97518 searchable files; 98 search pages; root metadata complete.')
