{ lib
, stdenv
, fetchurl
, writeShellScriptBin
, ripgrep
, glibc
}:

let
  version = "0.2.39-herdr.9";
  sources = {
    x86_64-linux = {
      asset = "freebuff-linux-x64.tar.gz";
      sha256 = "1abe0f117dd827308cb9538a31575b4aa3423b76ba7e99e15d6963b219c109c6";
      loader = "ld-linux-x86-64.so.2";
    };
    aarch64-linux = {
      asset = "freebuff-linux-arm64.tar.gz";
      sha256 = "2726f519a76f9a2924990aba1a0d8cbb96b1c18afe9bfcddd980191369dccb16";
      loader = "ld-linux-aarch64.so.1";
    };
    aarch64-darwin = {
      asset = "freebuff-darwin-arm64.tar.gz";
      sha256 = "34362ecf6b35452f7d2cb62a600fb75b2d3100960b9b431ec8d39520b39ff1a4";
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
