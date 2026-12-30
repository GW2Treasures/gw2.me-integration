FROM ruby:4.1.0@sha256:1708bf09b91141da03e853d11e20610753a2f9619c7fe2664b7b15c9b69ac3e2 AS build
WORKDIR /app
COPY Gemfile Gemfile.lock ./
RUN bundle config set --local frozen true && bundle install

FROM ruby:4.1.0-slim@sha256:3f3a5326879d9881702b780805a42d9b2865ba103564f66a60c7eb8adcfeac6a
WORKDIR /app
COPY --from=build /usr/local/bundle /usr/local/bundle
COPY Gemfile Gemfile.lock app.rb ./
ENV APP_ENV=production
CMD ["bundle", "exec", "ruby", "app.rb"]
