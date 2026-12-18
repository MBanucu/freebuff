{ lib
, stdenv
, fetchurl
, writeShellScriptBin
, ripgrep
, glibc
}:

let
  version = "0.2.39-herdr.7";
  sources = {
    x86_64-linux = {
      asset = "freebuff-linux-x64.tar.gz";
      sha256 = "e664084655846b394b2af9fd44c273f9f26a722e36fe6434b3c438fe27679b35";
      loader = "ld-linux-x86-64.so.2";
    };
    aarch64-linux = {
      asset = "freebuff-linux-arm64.tar.gz";
      sha256 = "3bb7debb871923b40ae4e115090e2a97cbf2dada652598ac74ac254f3dc5ed3f";
      loader = "ld-linux-aarch64.so.1";
    };
    aarch64-darwin = {
      asset = "freebuff-darwin-arm64.tar.gz";
      sha256 = "59b2cbb7825a81c9a5fc806c1c912fd697775b8498941d0fa17ab33feb3dc772";
      loader = null;
    };
  };
  source = sources.${stdenv.hostPlatform.system}
    or (throw "freebuff: unsupported system ${stdenv.hostPlatform.system}");

  binary = stdenv.mkDerivation {
    pname = "freebuff-binary";
    inherit version;
    src = fetchurl {
      url = "https://github.com/MBanucu/freebuff/releases/download/v${version}/${source.asset}";
      inherit (source) sha256;
    };
    unpackPhase = ''
      runHook preUnpack
      mkdir source && tar xzf $src -C source
      runHook postUnpack
    '';
    installPhase = ''
      runHook preInstall
      mkdir -p $out/libexec/freebuff
      cp source/freebuff source/tree-sitter.wasm $out/libexec/freebuff/
      chmod +x $out/libexec/freebuff/freebuff
      runHook postInstall
    '';
    # Do NOT patchelf/strip: the Bun standalone payload appended to the
    # ELF breaks under patchelf (binary degrades to plain `bun`,
    # --version prints the Bun version). The wrapper below invokes the
    # nixpkgs glibc loader explicitly instead, like the Termux bundle.
    dontStrip = true;
    dontPatchELF = true;
  };
in
writeShellScriptBin "freebuff" ''
  # Store is read-only: embedded ripgrep cannot self-extract next to the
  # binary, so point the CLI at nixpkgs ripgrep.
  export CODEBUFF_RG_PATH="''${CODEBUFF_RG_PATH:-${lib.getExe ripgrep}}"
  export FREEBUFF_BINARY_PATH="${binary}/libexec/freebuff/freebuff"
  ${lib.optionalString (source.loader != null) ''
    export FREEBUFF_LOADER_PATH="${glibc}/lib/${source.loader}"
    export FREEBUFF_LIBRARY_PATH="${glibc}/lib"
    exec "${glibc}/lib/${source.loader}" --library-path "${glibc}/lib" \
      "${binary}/libexec/freebuff/freebuff" "$@"
  ''}
  ${lib.optionalString (source.loader == null) ''
    exec "${binary}/libexec/freebuff/freebuff" "$@"
  ''}
'' // {
  meta = {
    description = "Freebuff CLI with native herdr agent-state reporting and OSC 7501 (fork)";
    homepage = "https://github.com/MBanucu/freebuff";
    license = lib.licenses.mit;
    mainProgram = "freebuff";
    platforms = builtins.attrNames sources;
  };
}
