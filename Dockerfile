FROM node:24-slim

ENV NODE_ENV=production
WORKDIR /home/node/clues-for-two

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

USER node
EXPOSE 2000
CMD ["node", "app.js"]
