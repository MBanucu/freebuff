{ lib
, stdenv
, fetchurl
, autoPatchelfHook
, makeWrapper
, ripgrep
}:

let
  version = "0.2.39-herdr.5";
  sources = {
    x86_64-linux = {
      asset = "freebuff-linux-x64.tar.gz";
      hash = "sha256-91ca3df853553a93fe0b3f98ae1f3ddfc6d03dbfa034bf86adf37d4d75458dc0";
    };
    aarch64-linux = {
      asset = "freebuff-linux-arm64.tar.gz";
      hash = "sha256-0638d7b64c1d589db6b0a03d47239c6df7b6ca0d2eda30de3a5b3212fa3345c3";
    };
    aarch64-darwin = {
      asset = "freebuff-darwin-arm64.tar.gz";
      hash = "sha256-ccadf5460c3b30ebbbcc47833831a12652ef389696196cdb787f606b2537e5d7";
    };
  };
  source = sources.${stdenv.hostPlatform.system}
    or (throw "freebuff: unsupported system ${stdenv.hostPlatform.system}");
in
stdenv.mkDerivation {
  pname = "freebuff";
  inherit version;

  src = fetchurl {
    url = "https://github.com/MBanucu/freebuff/releases/download/v${version}/${source.asset}";
    # fetchurl accepts the hex digest from the release SHA256SUMS.txt;
    # strip the sha256- prefix used above for readability.
    sha256 = lib.removePrefix "sha256-" source.hash;
  };

  nativeBuildInputs = [ makeWrapper ]
    ++ lib.optionals stdenv.hostPlatform.isLinux [ autoPatchelfHook ];

  # The Bun-compiled binary only links glibc; autoPatchelf rewrites the
  # /lib64/ld-linux interpreter that stock NixOS does not provide.
  buildInputs = lib.optionals stdenv.hostPlatform.isLinux [ stdenv.cc.cc.lib ];

  unpackPhase = ''
    runHook preUnpack
    mkdir source && tar xzf $src -C source
    runHook postUnpack
  '';

  installPhase = ''
    runHook preInstall
    mkdir -p $out/libexec/freebuff $out/bin
    cp source/freebuff source/tree-sitter.wasm $out/libexec/freebuff/
    chmod +x $out/libexec/freebuff/freebuff
    # The store is read-only, so the embedded ripgrep cannot self-extract
    # next to the binary: point the CLI at nixpkgs ripgrep instead.
    makeWrapper $out/libexec/freebuff/freebuff $out/bin/freebuff \
      --set-default CODEBUFF_RG_PATH ${lib.getExe ripgrep} \
      --set-default FREEBUFF_BINARY_PATH $out/libexec/freebuff/freebuff
    runHook postInstall
  '';

  meta = {
    description = "Freebuff CLI with native herdr agent-state reporting and OSC 7501 (fork)";
    homepage = "https://github.com/MBanucu/freebuff";
    license = lib.licenses.mit;
    mainProgram = "freebuff";
    platforms = builtins.attrNames sources;
  };
}
