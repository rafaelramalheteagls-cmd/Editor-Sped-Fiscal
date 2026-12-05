#!/bin/bash
cd "$(dirname "$0")"

echo "======================================================="
echo "      SPED FISCAL EDITOR PRO - INICIALIZADOR LINUX"
echo "======================================================="
echo ""

if ! command -v node &> /dev/null; then
    echo "Node.js não foi encontrado no seu Linux."
    echo "Instale através de https://nodejs.org/ ou com seu gerenciador de pacotes."
    exit 1
fi

if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)'; then
    echo "Instale o Node.js 24 ou superior para iniciar o Editor SPED Fiscal."
    exit 1
fi

if [ ! -d "node_modules" ]; then
    if ! command -v bun &> /dev/null; then
        echo "Instale o Bun 1.3.14 ou superior em https://bun.com/ para instalar as dependências."
        exit 1
    fi
    echo "Instalando dependências na primeira execução..."
    bun install --frozen-lockfile || exit 1
fi

echo "Abrindo o navegador em http://localhost:3000..."
(sleep 2 && (xdg-open "http://localhost:3000" || sensible-browser "http://localhost:3000")) &

npm run dev
