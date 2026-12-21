{ lib
, stdenv
, fetchurl
, writeShellScriptBin
, ripgrep
, glibc
}:

let
  version = "0.2.39-herdr.14";
  sources = {
    x86_64-linux = {
      asset = "freebuff-linux-x64.tar.gz";
      sha256 = "fc4d386ca004803dcb7b03b0521db4fe615b6f0327fe432b47ade4bbad60f8c3";
      loader = "ld-linux-x86-64.so.2";
    };
    aarch64-linux = {
      asset = "freebuff-linux-arm64.tar.gz";
      sha256 = "ceaf79f43e37e68afcb16616c6938c422b94723676e5b3521077dbf7bcbd0a24";
      loader = "ld-linux-aarch64.so.1";
    };
    aarch64-darwin = {
      asset = "freebuff-darwin-arm64.tar.gz";
      sha256 = "e5c5bf8b596ab02159a0c8fddd98b44c44e5906dca1301d1ae079e83129eaa8a";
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
    exec -a freebuff "${glibc}/lib/${source.loader}" --library-path "${glibc}/lib" \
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
