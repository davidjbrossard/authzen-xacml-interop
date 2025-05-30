# Instructions
Run
`domtool domain -i search-interop -o search-interop.yaml --xacml-specifications=..\src-gen -m http://axiomatics.com/alfa/identifier/authzen.search.record`

- `-i` indicates the source folder
- `-o` indicates the output file
- `--xacml-specifications` indicates the source folder for the XACML files
- `-m` indicates the main policy identifier

`domtool` can be found in `policy-testing-framework-apiTutorial\bin\domtool-0.10.0\bin`.