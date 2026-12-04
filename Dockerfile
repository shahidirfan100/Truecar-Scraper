FROM apify/actor-node:22

ENV APIFY_LOG_LEVEL=INFO

COPY --chown=myuser:myuser package*.json Dockerfile ./
RUN npm --quiet set progress=false \
	&& npm install --omit=dev \
	&& node -e "import('impit').then((m) => console.log('impit OK:', Object.keys(m)))" \
	&& rm -r ~/.npm

COPY --chown=myuser:myuser . ./

CMD npm start --silent
